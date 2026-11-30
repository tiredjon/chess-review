"""«Ход мастера»: упражнения по партиям книг легальны, ученик — победитель, позиции —
миттельшпиль, ходы по очереди и заканчиваются ходом ученика."""

import chess
import pytest

from app.books.courses import BookGame, book_games
from app.middlegames.master import exercise_for, master_exercise, master_exercises
from app.middlegames.rules import GUESS_MOVES, MIN_GUESS_MOVES
from app.review.phases import is_endgame


def test_most_book_games_become_exercises() -> None:
    exercises = master_exercises()
    decisive = [g for g in book_games() if g.result in {"1-0", "0-1"}]
    assert len(exercises) >= 40
    assert len(exercises) <= len(decisive)
    assert len({ex.key for ex in exercises}) == len(exercises)


@pytest.mark.parametrize("ex", master_exercises(), ids=lambda ex: ex.key)
def test_exercise_is_consistent(ex) -> None:  # type: ignore[no-untyped-def]
    winner = chess.WHITE if ex.result == "1-0" else chess.BLACK
    assert ex.color == winner
    board = chess.Board(ex.fen)
    assert board.turn == ex.color
    assert not is_endgame(board)
    # Позиция старта — после `intro_san` от начальной.
    replay = chess.Board()
    for san in ex.intro_san:
        replay.push_san(san)
    assert replay.fen() == ex.fen
    assert len(ex.intro_san) == ex.start_ply
    assert MIN_GUESS_MOVES <= ex.guesses <= GUESS_MOVES
    assert ex.moves[-1].student
    for i, move in enumerate(ex.moves):
        assert move.ply == ex.start_ply + i + 1
        assert move.student == (board.turn == ex.color)
        parsed = chess.Move.from_uci(move.uci)
        assert board.is_legal(parsed)
        assert board.san(parsed) == move.san
        board.push(parsed)


def _book(pgn: str, result: str) -> BookGame:
    return BookGame(
        key="test-1",
        white="A",
        black="B",
        year=1911,
        result=result,
        annotator="Edward Lasker",
        pgn=pgn,
        positions=frozenset(),
    )


def test_draws_and_short_games_are_skipped() -> None:
    pgn = '[Result "1/2-1/2"]\n\n1. e4 e5 2. Nf3 Nc6 1/2-1/2'
    assert exercise_for(_book(pgn, "1/2-1/2")) is None
    # Победа без миттельшпиля (мат в дебюте) — угадывать нечего.
    mate = '[Result "1-0"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0'
    assert exercise_for(_book(mate, "1-0")) is None


def test_lookup_by_key() -> None:
    first = master_exercises()[0]
    assert master_exercise(first.key) is first
    assert master_exercise("nope") is None
