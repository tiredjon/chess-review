"""Правила тренажёра миттельшпиля. Чистые данные, без I/O.

Те же числа — во фронтенде (`web/src/components/middlegames/scoring.ts`): там считается оценка
хода и итог попытки, здесь — отбор позиций и проверка присланного итога.
"""

from typing import Literal

from app.review.types import MoveClass

# «Ход мастера»: сколько своих ходов угадывать в партии и меньше скольких — партия не берётся.
GUESS_MOVES = 8
MIN_GUESS_MOVES = 4
# Очки за ход: как мастер — 2, близко по движку — 1, иначе 0.
POINTS_PER_MOVE = 2

# «Из моих партий»: ход в миттельшпиле класса mistake / blunder (или miss) при win% до хода
# не ниже `HOLD_GOAL_MIN`. Цель — по win% начальной позиции глазами ученика:
# ≥ `WIN_GOAL_MIN` — сохранить перевес, иначе — удержать позицию.
WIN_GOAL_MIN = 65.0
HOLD_GOAL_MIN = 35.0
SOURCE_CLASSES = (MoveClass.MISTAKE, MoveClass.BLUNDER)

# Сколько своих ходов доиграть против бота до оценки позиции.
PLAY_MOVES = 10

Goal = Literal["win", "hold"]


def goal_for(win_before: float) -> Goal | None:
    if win_before >= WIN_GOAL_MIN:
        return "win"
    if win_before >= HOLD_GOAL_MIN:
        return "hold"
    return None
