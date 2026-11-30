"""Автоимпорт с Chess.com: новые партии пользователя → `games` → анализ в очереди.

У Chess.com нет вебхуков, поэтому воркер опрашивает архивы по расписанию (cron ARQ,
`sync_chesscom`, раз в `chesscom_sync_interval_min` минут) и сразу после включения
автоимпорта в профиле (`sync_chesscom_user`). Забираются текущий и прошлый календарный
месяц: партия, сыгранная перед полуночью 1-го числа, не теряется. Разбираются только
партии, сыгранные после включения автоимпорта (и за `chesscom_sync_lookback_h` часов
до него) и ещё без анализа, — не больше
`chesscom_sync_max_analyses` за проход, новые первыми; остальные — в следующих проходах.
"""

import asyncio
import uuid
from datetime import UTC, datetime
from typing import Any

import httpx
import structlog
from sqlalchemy import exists, select, update

from app.core.config import Settings
from app.db.models import Analysis, AnalysisStatus, Game, GameSource, User
from app.db.session import Database
from app.importers.chesscom import ChessComClient
from app.importers.http import RetryPolicy, SourceError
from app.importers.sources import convert_page
from app.importers.store import insert_games
from app.workers.analysis import enqueue_analysis

log = structlog.get_logger(__name__)

TASK_NAME = "sync_chesscom_user"
CRON_NAME = "sync_chesscom"
# Текущий и прошлый календарный месяц.
MONTHS = 2


def job_id(user_id: uuid.UUID) -> str:
    return f"sync:{user_id}"


async def enqueue_sync(arq: Any, user_id: uuid.UUID) -> None:
    """Синхронизация одного пользователя вне расписания (после включения автоимпорта)."""
    await arq.enqueue_job(TASK_NAME, str(user_id), _job_id=job_id(user_id))


async def sync_chesscom(ctx: dict[str, Any]) -> int:
    """Cron: все пользователи с автоимпортом по очереди; возвращает число новых партий.
    Ошибка у одного пользователя не мешает остальным."""
    db: Database = ctx["db"]
    async with db.sessionmaker() as session:
        user_ids = list(
            await session.scalars(
                select(User.id).where(
                    User.chesscom_auto_sync_since.is_not(None),
                    User.chesscom_username.is_not(None),
                )
            )
        )
    total = 0
    for user_id in user_ids:
        try:
            total += await _sync(ctx, user_id)
        except SourceError as exc:
            log.warning("sync.source_failed", user_id=str(user_id), error=str(exc))
        except Exception:
            log.exception("sync.failed", user_id=str(user_id))
    return total


async def sync_chesscom_user(ctx: dict[str, Any], user_id: str) -> int:
    """Задача ARQ: синхронизация одного пользователя; число новых партий."""
    try:
        return await _sync(ctx, uuid.UUID(user_id))
    except SourceError as exc:
        log.warning("sync.source_failed", user_id=user_id, error=str(exc))
        return 0


async def _sync(ctx: dict[str, Any], user_id: uuid.UUID) -> int:
    settings: Settings = ctx["settings"]
    db: Database = ctx["db"]
    http: httpx.AsyncClient = ctx["http"]
    log_ = log.bind(user_id=str(user_id))

    async with db.sessionmaker() as session:
        user = await session.get(User, user_id)
    if user is None or user.chesscom_auto_sync_since is None or not user.chesscom_username:
        return 0
    username = user.chesscom_username

    client = ChessComClient(
        http, base_url=settings.chesscom_api_url, policy=RetryPolicy.from_settings(settings)
    )
    new = 0
    async for page in client.games(username, MONTHS, today=datetime.now(UTC).date()):
        async with db.sessionmaker() as session:
            known = set(
                await session.scalars(
                    select(Game.external_id).where(
                        Game.user_id == user_id,
                        Game.source == GameSource.CHESSCOM,
                        Game.external_id.in_([game.external_id for game in page]),
                    )
                )
            )
            # Разбор PGN — CPU, а месяц активного игрока — сотни партий: только новые.
            fresh = [game for game in page if game.external_id not in known]
            if not fresh:
                continue
            games = await asyncio.to_thread(convert_page, fresh, username)
            new += await insert_games(session, user, GameSource.CHESSCOM, games)
            await session.commit()

    analysis_ids = await _queue_analyses(db, settings, user_id)
    for analysis_id in analysis_ids:
        # Неудача постановки не страшна: анализ остаётся `queued`, а открытие партии
        # (`POST /games/{id}/analyze`) ставит такой анализ в очередь заново.
        try:
            await enqueue_analysis(ctx["redis"], analysis_id)
        except Exception:
            log_.exception("sync.enqueue_failed", analysis_id=str(analysis_id))
    log_.info("sync.done", new_games=new, analyses=len(analysis_ids))
    return new


async def _queue_analyses(db: Database, settings: Settings, user_id: uuid.UUID) -> list[uuid.UUID]:
    """Анализы для партий после включения автоимпорта, у которых ещё нет ни одного
    анализа (и неудачного: упавший разбор не повторяется по кругу)."""
    async with db.sessionmaker() as session:
        # Блокировка пользователя: два прохода одновременно не создадут двух анализов.
        user = await session.get(User, user_id, with_for_update=True)
        if user is None or user.chesscom_auto_sync_since is None:
            await session.commit()
            return []
        rows = await session.scalars(
            select(Game)
            .where(
                Game.user_id == user_id,
                Game.source == GameSource.CHESSCOM,
                Game.played_at >= user.chesscom_auto_sync_since,
                ~exists().where(Analysis.game_id == Game.id),
            )
            .order_by(Game.played_at.desc())
            .limit(settings.chesscom_sync_max_analyses)
        )
        analyses = [
            Analysis(game_id=game.id, depth=settings.analysis_depth, status=AnalysisStatus.QUEUED)
            for game in rows
        ]
        session.add_all(analyses)
        await session.execute(
            update(User).where(User.id == user_id).values(chesscom_synced_at=datetime.now(UTC))
        )
        await session.commit()
        return [analysis.id for analysis in analyses]
