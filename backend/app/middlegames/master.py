"""«Ход мастера»: упражнения по партиям книг Ласкера и Капабланки (`app/books/data`).

Ученик играет за победителя партии и угадывает его ходы в миттельшпиле: старт — первая
позиция миттельшпиля (по `review/phases.py`, книга неизвестна), где ходит победитель; дальше
до `GUESS_MOVES` его ходов, пока партия не перешла в эндшпиль и не кончилась. Ходы соперника
делаются сами. Ничьи и партии, где угадывать меньше `MIN_GUESS_MOVES` ходов, не берутся.

Ответы (ходы мастера и комментарии автора) уходят на фронт целиком: оценку хода считает он
(движком, `POST /engine/analyse`), здесь — только отбор. Порядок — порядок партий в книгах.
"""

import io
from dataclasses import dataclass
from functools import lru_cache

import chess
import chess.pgn

from app.books.courses import BOOK_TITLES, BookGame, book_games
from app.middlegames.rules import GUESS_MOVES, MIN_GUESS_MOVES
from app.review.phases import game_phases
from app.review.types import Phase

_WINNER = {"1-0": chess.WHITE, "0-1": chess.BLACK}


@dataclass(frozen=True, slots=True)
class MasterMove:
    # Полуход партии после этого хода (1 — первый ход белых).
    ply: int
    uci: str
    san: str
    # Ход ученика (победителя) — его угадывают; иначе ход соперника.
    student: bool
    comment: str


@dataclass(frozen=True, slots=True)
class MasterExercise:
    key: str  # ключ партии книги, «lasker-1»
    white: str
    black: str
    year: int | None
    event: str | None
    opening: str | None
    annotator: str
    book: str | None
    result: str
    color: chess.Color
    # Позиция старта (ход ученика) и номер полухода, после которого она возникла.
    fen: str
    start_ply: int
    # Ход соперника, который привёл к позиции (для анимации), и ходы партии до старта в SAN.
    intro_san: list[str]
    moves: tuple[MasterMove, ...]

    @property
    def guesses(self) -> int:
        return sum(1 for move in self.moves if move.student)


def _header(game: chess.pgn.Game, name: str) -> str | None:
    value = game.headers.get(name, "").strip()
    return value if value and value != "?" else None


def exercise_for(book: BookGame) -> MasterExercise | None:
    """Упражнение по партии книги; None — партия не подходит (ничья, мало ходов)."""
    color = _WINNER.get(book.result)
    if color is None:
        return None
    game = chess.pgn.read_game(io.StringIO(book.pgn))
    if game is None:  # pragma: no cover — PGN книги проверен тестом
        return None
    nodes = list(game.mainline())
    boards = [game.board()] + [node.board() for node in nodes]
    phases = game_phases(boards)
    start = next(
        (
            i
            for i, board in enumerate(boards[:-1])
            if phases[i] == Phase.MIDDLEGAME and board.turn == color
        ),
        None,
    )
    if start is None:
        return None
    moves: list[MasterMove] = []
    guesses = 0
    for index in range(start, len(nodes)):
        if phases[index] == Phase.ENDGAME:
            break
        board = boards[index]
        node = nodes[index]
        student = board.turn == color
        if student and guesses == GUESS_MOVES:
            break
        moves.append(
            MasterMove(
                ply=index + 1,
                uci=node.move.uci(),
                san=board.san(node.move),
                student=student,
                comment=" ".join(node.comment.split()),
            )
        )
        guesses += student
    # Последний ход — ход ученика: ответ соперника после него ничего не проверяет.
    while moves and not moves[-1].student:
        moves.pop()
    if guesses < MIN_GUESS_MOVES:
        return None
    return MasterExercise(
        key=book.key,
        white=book.white,
        black=book.black,
        year=book.year,
        event=_header(game, "Event"),
        opening=_header(game, "Opening"),
        annotator=book.annotator,
        book=BOOK_TITLES.get(book.annotator),
        result=book.result,
        color=color,
        fen=boards[start].fen(),
        start_ply=start,
        intro_san=[node.san() for node in nodes[:start]],
        moves=tuple(moves),
    )


@lru_cache(maxsize=1)
def master_exercises() -> tuple[MasterExercise, ...]:
    return tuple(ex for book in book_games() if (ex := exercise_for(book)) is not None)


def master_exercise(key: str) -> MasterExercise | None:
    return next((ex for ex in master_exercises() if ex.key == key), None)
