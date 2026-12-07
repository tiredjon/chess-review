"""Библиотека пазлов из открытой базы Lichess (CC0, https://database.lichess.org/#puzzles).

Импорт (`python -m app.puzzles.library_import`) берёт отобранную часть базы: надёжный рейтинг,
популярные и сыгранные задачи, не длиннее `PUZZLE_MAX_PLAYER_MOVES` ходов игрока, и не больше
`per_bucket` задач в каждой корзине «тема × сотня рейтинга» — чтобы редкие темы и крайние
рейтинги были представлены, а частые не заполнили всё.

Выдача: пазл библиотеки с рейтингом рядом с рейтингом пользователя в пазлах (окно расширяется,
если рядом ничего нет) копируется в его `puzzles` со ссылкой `library_id` — дальше попытки,
повторение и забеги работают как с пазлами из своих партий. Рейтинг пользователя — Эло:
старт — рейтинг партий, первые `PROVISIONAL` попыток с большим K.
"""

import csv
import uuid
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import chess
from sqlalchemy import ColumnElement, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import LibraryPuzzle, Puzzle, User
from app.review.thresholds import PUZZLE_MAX_PLAYER_MOVES
from app.review.types import Phase

# Темы Lichess → словарь тем приложения (мотивы `review/motifs` и темы, которых в разборе нет).
# Темы оценки (crushing, advantage, equality), длины (short, long…) и редкие маты по имени
# не переносятся: имена матов сводятся к `mate_in_n`.
LICHESS_THEMES: dict[str, str] = {
    "fork": "fork",
    "pin": "pin",
    "skewer": "skewer",
    "discoveredAttack": "discovered_attack",
    "discoveredCheck": "discovered_check",
    "doubleCheck": "double_check",
    "mate": "mate_in_n",
    "mateIn1": "mate_in_n",
    "mateIn2": "mate_in_n",
    "mateIn3": "mate_in_n",
    "mateIn4": "mate_in_n",
    "mateIn5": "mate_in_n",
    "backRankMate": "back_rank",
    "smotheredMate": "smothered_mate",
    "trappedPiece": "trapped_piece",
    "hangingPiece": "hanging_piece",
    "capturingDefender": "removing_defender",
    "promotion": "promotion",
    "underPromotion": "promotion",
    "advancedPawn": "promotion_threat",
    "attraction": "attraction",
    "deflection": "deflection",
    "sacrifice": "sacrifice",
    "quietMove": "quiet_move",
    "zugzwang": "zugzwang",
    "intermezzo": "intermezzo",
    "clearance": "clearance",
    "interference": "interference",
    "xRayAttack": "x_ray",
    "defensiveMove": "defensive_move",
    "exposedKing": "exposed_king",
    "kingsideAttack": "kingside_attack",
    "rookEndgame": "rook_endgame",
    "pawnEndgame": "pawn_endgame",
    "queenEndgame": "queen_endgame",
    "bishopEndgame": "bishop_endgame",
    "knightEndgame": "knight_endgame",
    "queenRookEndgame": "queen_rook_endgame",
}
LIBRARY_THEMES = frozenset(LICHESS_THEMES.values())
PHASES = {phase.value: phase for phase in Phase}

MIN_RATING = 600
MAX_RATING = 2800
MAX_RATING_DEV = 90
MIN_POPULARITY = 80
MIN_PLAYS = 300
PER_BUCKET = 450
BUCKET = 100

# Окна поиска вокруг рейтинга: сначала близкие, потом шире, потом любой.
WINDOWS = (75, 150, 300, 600)
START_RATING = 1500
PROVISIONAL = 20
K_PROVISIONAL = 48
K_STABLE = 20
# Забег: от рейтинга минус `RUSH_START` вверх на `RUSH_STEP` за каждый пройденный пазл.
RUSH_START = 500
RUSH_STEP = 40

LICHESS_TRAINING_URL = "https://lichess.org/training/"


@dataclass(frozen=True, slots=True)
class LibraryRow:
    id: str
    fen: str
    moves_uci: tuple[str, ...]
    rating: int
    rating_dev: int
    popularity: int
    plays: int
    themes: tuple[str, ...]
    phase: Phase | None
    opening: str | None


def parse_row(row: dict[str, str]) -> LibraryRow | None:  # noqa: PLR0911
    """Строка CSV Lichess → пазл библиотеки; None — не проходит отбор или не разбирается."""
    try:
        rating = int(row["Rating"])
        rating_dev = int(row["RatingDeviation"])
        popularity = int(row["Popularity"])
        plays = int(row["NbPlays"])
    except (KeyError, ValueError):
        return None
    if not MIN_RATING <= rating <= MAX_RATING or rating_dev > MAX_RATING_DEV:
        return None
    if popularity < MIN_POPULARITY or plays < MIN_PLAYS:
        return None
    moves = tuple(row.get("Moves", "").split())
    # Ход соперника + решение нечётной длины (первый и последний — ходы игрока).
    solution = len(moves) - 1
    if solution < 1 or solution % 2 == 0 or (solution + 1) // 2 > PUZZLE_MAX_PLAYER_MOVES:
        return None
    lichess_themes = row.get("Themes", "").split()
    themes = tuple(sorted({LICHESS_THEMES[t] for t in lichess_themes if t in LICHESS_THEMES}))
    if not themes:
        return None
    phase = next((PHASES[t] for t in lichess_themes if t in PHASES), None)
    tags = row.get("OpeningTags", "").split()
    opening = tags[0].replace("_", " ")[:64] if tags else None
    puzzle_id = row.get("PuzzleId", "")
    fen = row.get("FEN", "")
    if not puzzle_id or len(puzzle_id) > 16 or not fen or len(fen) > 100:
        return None
    return LibraryRow(
        id=puzzle_id,
        fen=fen,
        moves_uci=moves,
        rating=rating,
        rating_dev=rating_dev,
        popularity=popularity,
        plays=plays,
        themes=themes,
        phase=phase,
        opening=opening,
    )


def is_valid(row: LibraryRow) -> bool:
    """Все ходы легальны (дорого — только для отобранных)."""
    try:
        board = chess.Board(row.fen)
        for uci in row.moves_uci:
            move = chess.Move.from_uci(uci)
            if not board.is_legal(move):
                return False
            board.push(move)
    except ValueError:
        return False
    return True


def select_rows(lines: Iterable[str], per_bucket: int = PER_BUCKET) -> Iterator[LibraryRow]:
    """Отбор из CSV: пазл берётся, если хотя бы одна его корзина «тема × сотня рейтинга» ещё
    не заполнена; считается во всех своих корзинах."""
    filled: Counter[tuple[str, int]] = Counter()
    for raw in csv.DictReader(lines):
        row = parse_row(raw)
        if row is None:
            continue
        bucket = row.rating // BUCKET
        keys = [(theme, bucket) for theme in row.themes]
        if all(filled[key] >= per_bucket for key in keys) or not is_valid(row):
            continue
        filled.update(keys)
        yield row


# --- Выдача ------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class LibraryFilters:
    theme: str | None = None
    phase: Phase | None = None


def library_conditions(filters: LibraryFilters) -> list[ColumnElement[bool]]:
    conditions: list[ColumnElement[bool]] = []
    if filters.theme is not None:
        conditions.append(LibraryPuzzle.themes.contains([filters.theme]))
    if filters.phase is not None:
        conditions.append(LibraryPuzzle.phase == filters.phase)
    return conditions


def _unseen(user_id: uuid.UUID) -> ColumnElement[bool]:
    return ~exists().where(Puzzle.user_id == user_id, Puzzle.library_id == LibraryPuzzle.id)


async def pick(
    session: AsyncSession,
    user_id: uuid.UUID,
    rating: int,
    filters: LibraryFilters,
    exclude_ids: Iterable[str] = (),
) -> LibraryPuzzle | None:
    """Случайный ещё не показанный пользователю пазл рядом с `rating` (окно расширяется)."""
    base = select(LibraryPuzzle).where(_unseen(user_id), *library_conditions(filters))
    excluded = list(exclude_ids)
    if excluded:
        base = base.where(LibraryPuzzle.id.not_in(excluded))
    for window in WINDOWS:
        found = await session.scalar(
            base.where(LibraryPuzzle.rating.between(rating - window, rating + window))
            .order_by(func.random())
            .limit(1)
        )
        if found is not None:
            return found
    return await session.scalar(
        base.order_by(func.abs(LibraryPuzzle.rating - rating), func.random()).limit(1)
    )


async def materialize(session: AsyncSession, user_id: uuid.UUID, item: LibraryPuzzle) -> Puzzle:
    """Копия пазла библиотеки у пользователя: позиция после хода соперника, решение — остальное.
    Та же позиция уже есть у пользователя (из его партии или раньше) — она и возвращается."""
    board = chess.Board(item.fen)
    board.push(chess.Move.from_uci(item.moves_uci[0]))
    fen = board.fen()
    existing = await session.scalar(
        select(Puzzle).where(Puzzle.user_id == user_id, Puzzle.fen == fen)
    )
    if existing is not None:
        if existing.library_id is None and existing.move_id is None:
            existing.library_id = item.id
        return existing
    puzzle = Puzzle(
        user_id=user_id,
        fen=fen,
        solution_uci=list(item.moves_uci[1:]),
        themes=list(item.themes),
        library_id=item.id,
    )
    session.add(puzzle)
    await session.flush()
    return puzzle


async def library_count(session: AsyncSession, filters: LibraryFilters) -> int:
    return int(
        (
            await session.execute(
                select(func.count()).select_from(LibraryPuzzle).where(*library_conditions(filters))
            )
        ).scalar_one()
    )


async def _counts(session: AsyncSession) -> tuple[dict[str, int], dict[Phase, int]]:
    exploded = select(func.unnest(LibraryPuzzle.themes).label("theme")).subquery()
    themes = await session.execute(
        select(exploded.c.theme, func.count()).group_by(exploded.c.theme)
    )
    phases = await session.execute(
        select(LibraryPuzzle.phase, func.count())
        .where(LibraryPuzzle.phase.is_not(None))
        .group_by(LibraryPuzzle.phase)
    )
    return (
        {str(theme): int(count) for theme, count in themes},
        {phase: int(count) for phase, count in phases if phase is not None},
    )


# Библиотека меняется только импортом: числа по темам кэшируются в процессе.
COUNTS_TTL = timedelta(minutes=10)
_counts_cache: dict[str, tuple[datetime, tuple[dict[str, int], dict[Phase, int]]]] = {}


async def cached_counts(session: AsyncSession) -> tuple[dict[str, int], dict[Phase, int]]:
    now = datetime.now(UTC)
    cached = _counts_cache.get("counts")
    if cached is not None and now - cached[0] < COUNTS_TTL:
        return cached[1]
    counts = await _counts(session)
    _counts_cache["counts"] = (now, counts)
    return counts


def clear_counts_cache() -> None:
    _counts_cache.clear()


# --- Рейтинг -----------------------------------------------------------------------------


async def start_rating(session: AsyncSession, user_id: uuid.UUID) -> int:
    """Рейтинг партий: по активной цели тренера, иначе по самому частому контролю."""
    from app.coach.goal import active_goal, current_rating, ratings  # noqa: PLC0415

    goal = await active_goal(session, user_id)
    if goal is not None:
        rating = await current_rating(session, user_id, goal.source.value, goal.time_class)
        if rating is not None:
            return rating
    options = await ratings(session, user_id)
    return options[0].rating if options else START_RATING


async def user_rating(session: AsyncSession, user: User) -> int:
    if user.puzzle_rating is None:
        user.puzzle_rating = await start_rating(session, user.id)
    return user.puzzle_rating


# Свой пазл: сложность — рейтинг игрока в той партии (ошибка «на его уровне»), каждый
# следующий ход решения сверх первого — дороже.
OWN_EXTRA_MOVE = 100


def own_puzzle_rating(game_elo: int | None, player_moves: int, fallback: int) -> int:
    """Примерная сложность пазла из своей партии; без рейтинга партии — от `fallback`."""
    base = game_elo if game_elo else fallback
    rating = base + OWN_EXTRA_MOVE * max(0, player_moves - 1)
    return max(MIN_RATING, min(MAX_RATING, rating))


def expected_score(rating: int, opponent: int) -> float:
    return 1.0 / (1.0 + 10 ** ((opponent - rating) / 400))


def rated(rating: int, rated_count: int, puzzle_rating: int, *, solved: bool) -> int:
    """Новый рейтинг пользователя после попытки (Эло, K побольше в первых попытках)."""
    k = K_PROVISIONAL if rated_count < PROVISIONAL else K_STABLE
    delta = k * ((1.0 if solved else 0.0) - expected_score(rating, puzzle_rating))
    return max(MIN_RATING - 200, min(MAX_RATING + 400, round(rating + delta)))
