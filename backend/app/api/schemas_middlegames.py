"""Схемы API тренажёра миттельшпиля."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.middlegames.rules import Goal


class ProgressOut(BaseModel):
    attempts: int
    successes: int
    # Лучший результат «Хода мастера», % от максимума очков; у позиций из партий — null.
    best: int | None = None


class MasterMoveOut(BaseModel):
    # Полуход партии после хода.
    ply: int
    uci: str
    san: str
    # Ход ученика (его угадывают); иначе — ответ соперника, он делается сам.
    student: bool
    # Комментарий автора книги к ходу (по-английски, как в книге); пусто — нет.
    comment: str


class MasterExerciseOut(ProgressOut):
    # Ключ партии книги (`lasker-1`) — ключ попытки с `source=master`.
    key: str
    white: str
    black: str
    year: int | None
    event: str | None
    opening: str | None
    annotator: str
    book: str | None
    result: str
    # Цвет ученика — победитель партии, он же на ходу в `fen`.
    color: Literal["white", "black"]
    fen: str
    # Полуходов сыграно до `fen`.
    start_ply: int
    # Ходы партии до `fen` (SAN).
    intro_san: list[str]
    # С `fen`: ходы ученика и ответы соперника по очереди; последний — ход ученика.
    moves: list[MasterMoveOut]
    # Сколько ходов угадывать; максимум очков — `guesses * points_per_move`.
    guesses: int


class MasterOut(BaseModel):
    points_per_move: int
    exercises: list[MasterExerciseOut]


class GamePositionOut(ProgressOut):
    # Id хода (ключ попытки с `source=game`).
    key: str
    fen: str
    goal: Goal
    game_id: uuid.UUID
    ply: int
    played_at: datetime | None
    opponent: str
    san: str
    best_san: str | None
    # Win% до хода глазами пользователя.
    win_before: float


class MineOut(BaseModel):
    # Сколько своих ходов доиграть до оценки позиции.
    play_moves: int
    positions: list[GamePositionOut]


class AttemptIn(BaseModel):
    source: Literal["master", "game"]
    key: str = Field(min_length=1, max_length=64)
    success: bool
    # «Из моих партий»: цель (с поправкой на оценку движка в начальной позиции).
    goal: Goal | None = None
    # «Ход мастера»: набранные очки и максимум (по оцененным ходам).
    score: int | None = Field(default=None, ge=0, le=1000)
    max_score: int | None = Field(default=None, ge=0, le=1000)
    # Полуходов сыграно с начальной позиции.
    plies: int = Field(ge=0, le=2000)
