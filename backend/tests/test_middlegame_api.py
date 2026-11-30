"""API тренажёра миттельшпиля: «Ход мастера» с прогрессом, позиции из своих партий (правила
отбора), попытки и их проверка, изоляция пользователей."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import delete

from app.core.config import Settings
from app.db.models import (
    Analysis,
    AnalysisStatus,
    Color,
    Game,
    GameSource,
    MiddlegameAttempt,
    Move,
    User,
)
from app.db.session import Database
from app.middlegames.master import master_exercises
from app.middlegames.rules import PLAY_MOVES, POINTS_PER_MOVE
from app.review.types import MoveClass, Phase
from tests.conftest import api_client

pytestmark = pytest.mark.integration

WHITE_TO_MOVE = "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R2QK2R w KQ - 0 10"
BLACK_TO_MOVE = "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R2Q1RK1 b - - 1 10"


@pytest.fixture
async def mdb(db: Database) -> Database:
    async with db.sessionmaker() as session:
        await session.execute(delete(MiddlegameAttempt))
        await session.commit()
    return db


async def other_user(db: Database) -> uuid.UUID:
    async with db.sessionmaker() as session:
        user = User(email=f"mg-{uuid.uuid4().hex[:8]}@example.com", password_hash="x")
        session.add(user)
        await session.commit()
        return user.id


def mv(
    ply: int,
    cls: MoveClass,
    *,
    win: tuple[float, float] = (80.0, 40.0),
    phase: Phase = Phase.MIDDLEGAME,
    miss: bool = False,
) -> Move:
    return Move(
        ply=ply,
        san=f"m{ply}",
        uci="a1a2",
        fen_before=WHITE_TO_MOVE if ply % 2 == 1 else BLACK_TO_MOVE,
        win_before=win[0],
        win_after=win[1],
        accuracy=50.0,
        move_class=cls,
        is_miss=miss,
        best_uci="d1e2",
        best_san="Qe2",
        phase=phase,
    )


def game(user_id: uuid.UUID, name: str, color: Color | None, day: int) -> Game:
    return Game(
        user_id=user_id,
        source=GameSource.PGN,
        external_id=f"{name}-{uuid.uuid4().hex[:6]}",
        pgn="*",
        white="me" if color == Color.WHITE else name,
        black="me" if color == Color.BLACK else name,
        result="1/2-1/2",
        played_at=datetime(2026, 10, day, tzinfo=UTC),
        user_color=color,
    )


def done(game_id: uuid.UUID, moves: list[Move]) -> Analysis:
    return Analysis(game_id=game_id, depth=10, status=AnalysisStatus.DONE, moves=moves)


@pytest.fixture
async def seeded(mdb: Database, settings: Settings) -> dict[str, Any]:
    """G1 — белые, две ошибки в миттельшпиле (берётся с большей потерей), ошибка соперника,
    ошибка в эндшпиле; G2 — чёрные, miss при win% 50 → цель «удержать»; G3 — ошибка при win% 20
    (не берётся); чужая партия."""
    uid = settings.default_user_id
    stranger = await other_user(mdb)
    g1 = game(uid, "Alice", Color.WHITE, 10)
    g2 = game(uid, "Bob", Color.BLACK, 12)
    g3 = game(uid, "Carol", Color.WHITE, 11)
    foreign = game(stranger, "Zed", Color.WHITE, 14)
    async with mdb.sessionmaker() as session:
        session.add_all([g1, g2, g3, foreign])
        await session.flush()
        g1_small = mv(21, MoveClass.MISTAKE, win=(80, 60))
        g1_big = mv(23, MoveClass.BLUNDER, win=(70, 10))
        g1_opponent = mv(22, MoveClass.BLUNDER)
        g2_miss = mv(30, MoveClass.INACCURACY, win=(50, 38), miss=True)
        foreign_move = mv(21, MoveClass.BLUNDER)
        session.add_all(
            [
                done(
                    g1.id,
                    [
                        g1_small,
                        g1_opponent,
                        g1_big,
                        mv(61, MoveClass.BLUNDER, win=(90, 10), phase=Phase.ENDGAME),
                    ],
                ),
                done(g2.id, [g2_miss]),
                done(g3.id, [mv(21, MoveClass.BLUNDER, win=(20, 5))]),
                done(foreign.id, [foreign_move]),
            ]
        )
        await session.commit()
    return {
        "g1": g1.id,
        "g1_big": g1_big.id,
        "g1_opponent": g1_opponent.id,
        "g2_miss": g2_miss.id,
        "foreign_move": foreign_move.id,
    }


async def test_master_list_with_progress(settings: Settings, mdb: Database) -> None:
    first = master_exercises()[0]
    max_score = first.guesses * POINTS_PER_MOVE
    async with api_client(settings) as ac:
        body = (await ac.get("/api/v1/middlegames/master")).json()
        assert body["points_per_move"] == POINTS_PER_MOVE
        assert len(body["exercises"]) == len(master_exercises())
        item = body["exercises"][0]
        assert item["key"] == first.key
        assert (item["attempts"], item["best"]) == (0, None)
        assert item["moves"][-1]["student"] is True
        assert item["color"] in {"white", "black"}

        ok = await ac.post(
            "/api/v1/middlegames/attempts",
            json={
                "source": "master",
                "key": first.key,
                "success": False,
                "score": max_score // 4,
                "max_score": max_score,
                "plies": 10,
            },
        )
        assert ok.status_code == 200, ok.text
        ok = await ac.post(
            "/api/v1/middlegames/attempts",
            json={
                "source": "master",
                "key": first.key,
                "success": True,
                "score": max_score - 1,
                "max_score": max_score,
                "plies": 15,
            },
        )
        assert ok.json() == {
            "attempts": 2,
            "successes": 1,
            "best": (max_score - 1) * 100 // max_score,
        }
        after = (await ac.get("/api/v1/middlegames/master")).json()["exercises"][0]
        assert (after["attempts"], after["successes"]) == (2, 1)


async def test_master_attempt_validation(settings: Settings, mdb: Database) -> None:
    first = master_exercises()[0]
    max_score = first.guesses * POINTS_PER_MOVE
    async with api_client(settings) as ac:
        base = {"source": "master", "key": first.key, "success": True, "plies": 3}
        missing = await ac.post("/api/v1/middlegames/attempts", json=base)
        assert missing.status_code == 422
        too_much = await ac.post(
            "/api/v1/middlegames/attempts",
            json=base | {"score": max_score + 2, "max_score": max_score + 2},
        )
        assert too_much.status_code == 422
        over = await ac.post(
            "/api/v1/middlegames/attempts", json=base | {"score": 5, "max_score": 4}
        )
        assert over.status_code == 422
        unknown = await ac.post(
            "/api/v1/middlegames/attempts",
            json=base | {"key": "nope-1", "score": 1, "max_score": 2},
        )
        assert unknown.status_code == 404
        assert unknown.json()["code"] == "middlegame_not_found"


async def test_mine_selection(settings: Settings, seeded: dict[str, Any]) -> None:
    async with api_client(settings) as ac:
        body = (await ac.get("/api/v1/middlegames/mine")).json()
    assert body["play_moves"] == PLAY_MOVES
    keys = [p["key"] for p in body["positions"]]
    # Свежие первыми: G2 (12-е), затем G1 (10-е); G3 и чужая — нет.
    assert keys == [str(seeded["g2_miss"]), str(seeded["g1_big"])]
    g2, g1 = body["positions"]
    assert (g2["goal"], g2["win_before"]) == ("hold", 50.0)
    assert (g1["goal"], g1["best_san"], g1["opponent"]) == ("win", "Qe2", "Alice")
    assert (g1["fen"], g1["game_id"]) == (WHITE_TO_MOVE, str(seeded["g1"]))


async def test_mine_attempts(settings: Settings, seeded: dict[str, Any]) -> None:
    key = str(seeded["g1_big"])
    async with api_client(settings) as ac:
        ok = await ac.post(
            "/api/v1/middlegames/attempts",
            json={"source": "game", "key": key, "goal": "win", "success": True, "plies": 19},
        )
        assert ok.json() == {"attempts": 1, "successes": 1, "best": None}
        no_goal = await ac.post(
            "/api/v1/middlegames/attempts",
            json={"source": "game", "key": key, "success": True, "plies": 19},
        )
        assert no_goal.status_code == 422
        for bad in (str(seeded["g1_opponent"]), str(seeded["foreign_move"]), "abc", "1" * 30):
            r = await ac.post(
                "/api/v1/middlegames/attempts",
                json={"source": "game", "key": bad, "goal": "hold", "success": False, "plies": 1},
            )
            assert r.status_code == 404, bad
        positions = (await ac.get("/api/v1/middlegames/mine")).json()["positions"]
    progress = {p["key"]: (p["attempts"], p["successes"]) for p in positions}
    assert progress[key] == (1, 1)


async def test_other_user_sees_own_progress(settings: Settings, mdb: Database) -> None:
    first = master_exercises()[0]
    async with api_client(settings) as ac:
        await ac.post(
            "/api/v1/middlegames/attempts",
            json={
                "source": "master",
                "key": first.key,
                "success": True,
                "score": 2,
                "max_score": 2,
                "plies": 1,
            },
        )
    stranger = await other_user(mdb)
    async with api_client(settings, stranger) as ac:
        item = (await ac.get("/api/v1/middlegames/master")).json()["exercises"][0]
        mine = (await ac.get("/api/v1/middlegames/mine")).json()["positions"]
    assert item["attempts"] == 0
    assert mine == []
