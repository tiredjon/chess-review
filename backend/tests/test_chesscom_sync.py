"""Автоимпорт с Chess.com: включение в профиле, cron-проход воркера (фейковый Chess.com),
постановка разборов только для новых партий и не больше лимита за проход."""

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from arq.connections import ArqRedis, RedisSettings, create_pool
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import select, update

from app.core.config import Settings
from app.db.models import Analysis, AnalysisStatus, Game, User
from app.db.session import Database
from app.workers import analysis as analysis_worker
from app.workers.sync import job_id, sync_chesscom, sync_chesscom_user
from tests.import_fakes import FakeChessCom

pytestmark = pytest.mark.integration


def month_start(now: datetime) -> datetime:
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def previous_month(now: datetime) -> tuple[int, int]:
    prev = month_start(now) - timedelta(days=1)
    return prev.year, prev.month


async def set_user(db: Database, settings: Settings, **values: Any) -> None:
    async with db.sessionmaker() as session:
        await session.execute(
            update(User).where(User.id == settings.default_user_id).values(values)
        )
        await session.commit()


async def get_user(db: Database, settings: Settings) -> User:
    async with db.sessionmaker() as session:
        user = await session.get(User, settings.default_user_id)
        assert user is not None
        return user


@pytest.fixture
async def clean_user(db: Database, settings: Settings) -> AsyncIterator[None]:
    reset = {
        "lichess_username": None,
        "chesscom_username": None,
        "chesscom_auto_sync_since": None,
        "chesscom_synced_at": None,
    }
    await set_user(db, settings, **reset)
    yield
    await set_user(db, settings, **reset)


@pytest.fixture
def chesscom() -> FakeChessCom:
    return FakeChessCom()


@pytest.fixture
async def arq(settings: Settings, redis: Redis) -> AsyncIterator[ArqRedis]:
    pool = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    yield pool
    await pool.aclose()


@pytest.fixture
async def ctx(
    settings: Settings, db: Database, chesscom: FakeChessCom, arq: ArqRedis
) -> AsyncIterator[dict[str, Any]]:
    fast = settings.model_copy(update={"import_rate_limit_wait_s": 0, "import_max_attempts": 1})
    async with httpx.AsyncClient(transport=httpx.MockTransport(chesscom)) as http:
        yield {"settings": fast, "db": db, "http": http, "redis": arq}


async def analyses(db: Database, settings: Settings) -> dict[str, Analysis]:
    """external_id партии → её анализ."""
    async with db.sessionmaker() as session:
        rows = await session.execute(
            select(Game.external_id, Analysis)
            .join(Analysis, Analysis.game_id == Game.id)
            .where(Game.user_id == settings.default_user_id)
        )
        return {row[0]: row[1] for row in rows}


async def game_ids(db: Database, settings: Settings) -> set[str]:
    async with db.sessionmaker() as session:
        rows = await session.scalars(
            select(Game.external_id).where(Game.user_id == settings.default_user_id)
        )
        return set(rows)


@pytest.mark.usefixtures("clean_user")
async def test_sync_imports_new_games_and_queues_analyses(
    db: Database, settings: Settings, ctx: dict[str, Any], chesscom: FakeChessCom, redis: Redis
) -> None:
    now = datetime.now(UTC)
    prev_year, prev_month = previous_month(now)
    chesscom.add_game("Bob", now.year, now.month, 1)
    chesscom.add_game("Bob", now.year, now.month, 2, white="opp", black="bob")
    chesscom.add_game("Bob", prev_year, prev_month, 3)  # до включения автоимпорта
    chesscom.add_game("Bob", now.year - 3, 1, 4)  # за окном синхронизации
    await set_user(db, settings, chesscom_username="Bob", chesscom_auto_sync_since=month_start(now))

    assert await sync_chesscom(ctx) == 3

    assert await game_ids(db, settings) == {"live/1", "live/2", "live/3"}
    queued = await analyses(db, settings)
    assert set(queued) == {"live/1", "live/2"}
    assert {a.status for a in queued.values()} == {AnalysisStatus.QUEUED}
    assert {a.depth for a in queued.values()} == {settings.analysis_depth}
    for analysis in queued.values():
        assert await redis.exists(f"arq:job:{analysis_worker.job_id(analysis.id)}")
    assert (await get_user(db, settings)).chesscom_synced_at is not None

    # Повторный проход: партии и анализы не дублируются; новая партия — разбирается.
    chesscom.add_game("Bob", now.year, now.month, 5)
    assert await sync_chesscom(ctx) == 1
    assert set(await analyses(db, settings)) == {"live/1", "live/2", "live/5"}


@pytest.mark.usefixtures("clean_user")
async def test_sync_limits_analyses_per_pass(
    db: Database, settings: Settings, ctx: dict[str, Any], chesscom: FakeChessCom
) -> None:
    now = datetime.now(UTC)
    for game_id in (1, 2, 3):
        chesscom.add_game("Bob", now.year, now.month, game_id)
    await set_user(db, settings, chesscom_username="bob", chesscom_auto_sync_since=month_start(now))
    ctx["settings"] = ctx["settings"].model_copy(update={"chesscom_sync_max_analyses": 2})

    await sync_chesscom_user(ctx, str(settings.default_user_id))
    assert len(await analyses(db, settings)) == 2

    # Остальные — в следующем проходе; упавший разбор заново не ставится.
    async with db.sessionmaker() as session:
        await session.execute(update(Analysis).values(status=AnalysisStatus.FAILED))
        await session.commit()
    await sync_chesscom_user(ctx, str(settings.default_user_id))
    await sync_chesscom_user(ctx, str(settings.default_user_id))
    statuses = sorted(a.status for a in (await analyses(db, settings)).values())
    assert statuses == [AnalysisStatus.FAILED, AnalysisStatus.FAILED, AnalysisStatus.QUEUED]


@pytest.mark.usefixtures("clean_user")
async def test_sync_skips_disabled_and_survives_source_errors(
    db: Database, settings: Settings, ctx: dict[str, Any], chesscom: FakeChessCom
) -> None:
    now = datetime.now(UTC)
    chesscom.add_game("Bob", now.year, now.month, 1)
    await set_user(db, settings, chesscom_username="Bob")

    # Автоимпорт выключен — к Chess.com не обращаемся.
    assert await sync_chesscom(ctx) == 0
    assert chesscom.requests == []

    # Ника нет на Chess.com — проход не падает, отметка синхронизации не ставится.
    await set_user(db, settings, chesscom_username="ghost", chesscom_auto_sync_since=now)
    assert await sync_chesscom(ctx) == 0
    assert await sync_chesscom_user(ctx, str(settings.default_user_id)) == 0
    assert chesscom.requests
    assert (await get_user(db, settings)).chesscom_synced_at is None
    assert await sync_chesscom_user(ctx, str(uuid.uuid4())) == 0


@pytest.mark.usefixtures("clean_user")
async def test_profile_toggles_auto_sync(
    client: AsyncClient, db: Database, settings: Settings, redis: Redis
) -> None:
    me = (await client.get("/api/v1/auth/me")).json()
    assert me["chesscom_auto_sync"] is False
    assert me["chesscom_synced_at"] is None

    no_username = await client.patch("/api/v1/auth/me", json={"chesscom_auto_sync": True})
    assert no_username.status_code == 422
    assert no_username.json()["code"] == "chesscom_username_required"

    on = await client.patch(
        "/api/v1/auth/me", json={"chesscom_username": "Bob", "chesscom_auto_sync": True}
    )
    assert on.status_code == 200, on.text
    assert on.json()["chesscom_auto_sync"] is True
    since = (await get_user(db, settings)).chesscom_auto_sync_since
    assert since is not None
    # Партии за сутки до включения тоже разбираются.
    lookback = datetime.now(UTC) - since
    assert timedelta(hours=settings.chesscom_sync_lookback_h) <= lookback
    assert lookback < timedelta(hours=settings.chesscom_sync_lookback_h, minutes=1)
    assert await redis.exists(f"arq:job:{job_id(settings.default_user_id)}")

    # Повторное включение не сдвигает момент, с которого партии разбираются.
    again = await client.patch("/api/v1/auth/me", json={"chesscom_auto_sync": True})
    assert again.json()["chesscom_auto_sync"] is True
    assert (await get_user(db, settings)).chesscom_auto_sync_since == since

    # Ник удалён — автоимпорт выключается; явное выключение тоже работает.
    cleared = await client.patch("/api/v1/auth/me", json={"chesscom_username": ""})
    assert cleared.json()["chesscom_auto_sync"] is False
    await client.patch("/api/v1/auth/me", json={"chesscom_username": "Bob"})
    await client.patch("/api/v1/auth/me", json={"chesscom_auto_sync": True})
    off = await client.patch("/api/v1/auth/me", json={"chesscom_auto_sync": False})
    assert off.json()["chesscom_auto_sync"] is False
