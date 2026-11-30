"""SQL тренажёра миттельшпиля: позиции из своих партий, прогресс, запись попытки."""

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from sqlalchemy import Integer, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import MiddlegameAttempt
from app.endgames.queries import own_errors
from app.middlegames.rules import HOLD_GOAL_MIN, SOURCE_CLASSES, Goal, goal_for
from app.review.types import Phase

Source = Literal["master", "game"]


@dataclass(frozen=True, slots=True)
class Progress:
    attempts: int = 0
    successes: int = 0
    # Лучший результат «Хода мастера», % от максимума очков (у позиций из партий — None).
    best: int | None = None


@dataclass(frozen=True, slots=True)
class GamePosition:
    key: str
    fen: str
    goal: Goal
    game_id: uuid.UUID
    ply: int
    played_at: datetime | None
    opponent: str
    san: str
    best_san: str | None
    win_before: float
    progress: Progress


async def progress(
    session: AsyncSession, user_id: uuid.UUID, source: Source, keys: list[str] | None = None
) -> dict[str, Progress]:
    """Попытки, успехи и лучший результат по ключам источника (`keys=None` — все)."""
    share = func.max(
        func.floor(MiddlegameAttempt.score * 100.0 / func.nullif(MiddlegameAttempt.max_score, 0))
    )
    stmt = (
        select(
            MiddlegameAttempt.key,
            func.count(),
            func.coalesce(func.sum(cast(MiddlegameAttempt.success, Integer)), 0),
            share,
        )
        .where(MiddlegameAttempt.user_id == user_id, MiddlegameAttempt.source == source)
        .group_by(MiddlegameAttempt.key)
    )
    if keys is not None:
        stmt = stmt.where(MiddlegameAttempt.key.in_(keys))
    rows = await session.execute(stmt)
    return {
        key: Progress(int(n), int(ok), None if best is None else int(best))
        for key, n, ok, best in rows
    }


async def game_positions(
    session: AsyncSession, user_id: uuid.UUID, *, limit: int
) -> list[GamePosition]:
    """Своя ошибка в миттельшпиле (mistake / blunder / miss) при win% до хода ≥ 35, по одной на
    партию — та, где потеряно больше всего; свежие партии первыми."""
    rows = await own_errors(
        session,
        user_id,
        phase=Phase.MIDDLEGAME,
        classes=SOURCE_CLASSES,
        min_win_before=HOLD_GOAL_MIN,
        limit=limit,
    )
    stats = await progress(session, user_id, "game", [str(row["move_id"]) for row in rows])
    result = []
    for row in rows:
        goal = goal_for(row["win_before"])
        if goal is None:  # pragma: no cover — отсечено в SQL
            continue
        key = str(row["move_id"])
        result.append(
            GamePosition(
                key=key,
                fen=row["fen_before"],
                goal=goal,
                game_id=row["game_id"],
                ply=row["ply"],
                played_at=row["played_at"],
                opponent=row["opponent"],
                san=row["san"],
                best_san=row["best_san"],
                win_before=round(float(row["win_before"]), 1),
                progress=stats.get(key, Progress()),
            )
        )
    return result


async def add_attempt(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    source: Source,
    key: str,
    goal: Goal | None,
    success: bool,
    score: int | None,
    max_score: int | None,
    plies: int,
) -> Progress:
    session.add(
        MiddlegameAttempt(
            user_id=user_id,
            source=source,
            key=key,
            goal=goal,
            success=success,
            score=score,
            max_score=max_score,
            plies=plies,
        )
    )
    await session.flush()
    stats = await progress(session, user_id, source, [key])
    await session.commit()
    return stats.get(key, Progress())
