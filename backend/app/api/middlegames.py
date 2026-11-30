"""Тренажёр миттельшпиля: «Ход мастера» по партиям книг и доигрывание своих ошибок."""

from typing import Annotated

import chess
from fastapi import APIRouter, Query, status

from app.api.deps import CurrentUser, SessionDep, SettingsDep
from app.api.errors import ApiError, ErrorCode
from app.api.schemas_middlegames import (
    AttemptIn,
    GamePositionOut,
    MasterExerciseOut,
    MasterMoveOut,
    MasterOut,
    MineOut,
    ProgressOut,
)
from app.endgames.queries import own_move_exists
from app.middlegames import queries
from app.middlegames.master import master_exercise, master_exercises
from app.middlegames.rules import PLAY_MOVES, POINTS_PER_MOVE

router = APIRouter(tags=["middlegames"])


def _invalid(message: str) -> ApiError:
    return ApiError(status.HTTP_422_UNPROCESSABLE_CONTENT, ErrorCode.VALIDATION_ERROR, message)


def _not_found() -> ApiError:
    return ApiError(status.HTTP_404_NOT_FOUND, ErrorCode.MIDDLEGAME_NOT_FOUND, "Позиция не найдена")


@router.get("/middlegames/master")
async def middlegames_master(session: SessionDep, user: CurrentUser) -> MasterOut:
    """Упражнения «Ход мастера» с прогрессом пользователя."""
    stats = await queries.progress(session, user.id, "master")
    exercises = []
    for ex in master_exercises():
        done = stats.get(ex.key, queries.Progress())
        exercises.append(
            MasterExerciseOut(
                key=ex.key,
                white=ex.white,
                black=ex.black,
                year=ex.year,
                event=ex.event,
                opening=ex.opening,
                annotator=ex.annotator,
                book=ex.book,
                result=ex.result,
                color="white" if ex.color == chess.WHITE else "black",
                fen=ex.fen,
                start_ply=ex.start_ply,
                intro_san=ex.intro_san,
                moves=[
                    MasterMoveOut(
                        ply=m.ply, uci=m.uci, san=m.san, student=m.student, comment=m.comment
                    )
                    for m in ex.moves
                ],
                guesses=ex.guesses,
                attempts=done.attempts,
                successes=done.successes,
                best=done.best,
            )
        )
    return MasterOut(points_per_move=POINTS_PER_MOVE, exercises=exercises)


@router.get("/middlegames/mine")
async def middlegames_mine(
    session: SessionDep,
    user: CurrentUser,
    settings: SettingsDep,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> MineOut:
    """Позиции из своих партий: ошибка в миттельшпиле, цель — по win% до хода."""
    size = min(limit or settings.middlegames_mine_limit, settings.middlegames_mine_limit)
    rows = await queries.game_positions(session, user.id, limit=size)
    return MineOut(
        play_moves=PLAY_MOVES,
        positions=[
            GamePositionOut(
                key=row.key,
                fen=row.fen,
                goal=row.goal,
                game_id=row.game_id,
                ply=row.ply,
                played_at=row.played_at,
                opponent=row.opponent,
                san=row.san,
                best_san=row.best_san,
                win_before=row.win_before,
                attempts=row.progress.attempts,
                successes=row.progress.successes,
            )
            for row in rows
        ],
    )


@router.post("/middlegames/attempts")
async def middlegames_attempt(
    body: AttemptIn, session: SessionDep, user: CurrentUser
) -> ProgressOut:
    """Записать попытку; ответ — прогресс по этой позиции."""
    score, max_score, goal = body.score, body.max_score, body.goal
    if body.source == "master":
        exercise = master_exercise(body.key)
        if exercise is None:
            raise _not_found()
        if score is None or max_score is None:
            raise _invalid("Для «Хода мастера» нужны score и max_score")
        if max_score > exercise.guesses * POINTS_PER_MOVE or score > max_score:
            raise _invalid("Очков больше, чем возможно в упражнении")
        goal = None
    else:
        if goal is None:
            raise _invalid("Для позиции из партии нужна цель")
        if not (body.key.isdigit() and len(body.key) <= 18) or not await own_move_exists(
            session, user.id, int(body.key)
        ):
            raise _not_found()
        score = max_score = None
    done = await queries.add_attempt(
        session,
        user.id,
        source=body.source,
        key=body.key,
        goal=goal,
        success=body.success,
        score=score,
        max_score=max_score,
        plies=body.plies,
    )
    return ProgressOut(attempts=done.attempts, successes=done.successes, best=done.best)
