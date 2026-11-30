"""Библиотека пазлов Lichess: отбор строк CSV, импорт, выдача по рейтингу, рейтинг Эло,
повторение после ошибки, темы, задания тренера."""

import io
import uuid
from datetime import UTC, datetime

import chess
import pytest
from httpx import AsyncClient
from sqlalchemy import select, update

from app.core.config import Settings
from app.db.models import LibraryPuzzle, Puzzle, User
from app.db.session import Database
from app.puzzles.library import (
    K_PROVISIONAL,
    K_STABLE,
    PROVISIONAL,
    parse_row,
    rated,
    select_rows,
)
from app.puzzles.library_import import import_file
from app.review.types import Phase

HEADER = "PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags"
# Настоящие строки базы Lichess (CC0).
FORK_1494 = (
    "0017R,r2qk2r/pp2ppbp/1n1p2p1/3Pn3/2P5/2NBBP1P/PP3P2/R2QK2R b KQkq - 0 12,"
    "e5c4 d3c4 b6c4 d1a4 d8d7 a4c4,1494,77,95,6647,advantage fork long middlegame,"
    "https://lichess.org/x,Alekhine_Defense Alekhine_Defense_Other_variations"
)
FORK_977 = (
    "001wr,r4rk1/p3ppbp/Pp1q1np1/3PpbB1/2B5/2N5/1PPQ1PPP/3RR1K1 w - - 4 18,"
    "f2f3 d6c5 g1h1 c5c4,977,77,97,2555,advantage fork master masterVsMaster middlegame short,"
    "https://lichess.org/x,Pirc_Defense Pirc_Defense_Classical_Variation"
)
SKEWER_2146 = (
    "000qP,8/7R/8/5p2/4bk1P/8/2r2K2/6R1 w - - 7 51,f2f1 f4f3 f1e1 c2c1 e1d2 c1g1,"
    "2146,77,94,2176,crushing endgame exposedKing long skewer,https://lichess.org/x,"
)
PIN_1941 = (
    "001kG,rnbq3r/1p2bkpp/p4n2/8/2pNP3/2N5/PPP3PP/R1BQ1RK1 b - - 1 11,e7c5 d1h5 f7g8 h5c5,"
    "1941,76,93,1264,advantage opening pin short,https://lichess.org/x,"
    "Sicilian_Defense Sicilian_Defense_Najdorf_Variation"
)
ROOK_1573 = (
    "002Uy,8/8/1p6/k7/P1R5/1K5r/8/8 w - - 26 64,c4c3 h3c3 b3c3 a5a4 c3b2 a4b4,"
    "1573,75,97,7752,crushing defensiveMove endgame long rookEndgame,https://lichess.org/x,"
)
# Ни одной темы из словаря приложения — не берётся.
NO_THEME = (
    "0000D,5rk1/1p3ppp/pq3b2/8/8/1P1Q1N2/P4PPP/3R2K1 w - - 2 27,d3d6 f8d8 d6d8 f6d8,"
    "1433,75,96,37700,advantage endgame short,https://lichess.org/x,"
)
ALL = (FORK_1494, FORK_977, SKEWER_2146, PIN_1941, ROOK_1573, NO_THEME)


def csv_text(*rows: str) -> str:
    return "\n".join((HEADER, *rows)) + "\n"


def parsed(line: str) -> dict[str, str]:
    return dict(zip(HEADER.split(","), line.split(","), strict=True))


# --- Отбор -----------------------------------------------------------------------------


def test_parse_row_maps_themes_phase_opening() -> None:
    row = parse_row(parsed(FORK_1494))
    assert row is not None
    assert row.id == "0017R"
    assert row.themes == ("fork",)
    assert row.phase == Phase.MIDDLEGAME
    assert row.opening == "Alekhine Defense"
    assert row.moves_uci[0] == "e5c4"

    rook = parse_row(parsed(ROOK_1573))
    assert rook is not None
    assert rook.themes == ("defensive_move", "rook_endgame")
    assert rook.phase == Phase.ENDGAME
    assert rook.opening is None


@pytest.mark.parametrize(
    "line",
    [
        NO_THEME,
        FORK_977.replace(",977,77,97,2555,", ",977,77,60,2555,"),  # непопулярный
        FORK_977.replace(",977,77,97,2555,", ",977,120,97,2555,"),  # ненадёжный рейтинг
        FORK_977.replace(",977,77,97,2555,", ",977,77,97,50,"),  # мало сыграли
        FORK_977.replace(",977,77,97,2555,", ",450,77,97,2555,"),  # слишком лёгкий
        FORK_977.replace("f2f3 d6c5 g1h1 c5c4", "f2f3 d6c5 g1h1"),  # решение чётной длины
        # 5 ходов игрока — длиннее `PUZZLE_MAX_PLAYER_MOVES`.
        FORK_977.replace("f2f3 d6c5 g1h1 c5c4", "a a b c d e f g h i j"),
    ],
)
def test_parse_row_rejects(line: str) -> None:
    assert parse_row(parsed(line)) is None


def test_select_rows_caps_buckets_and_checks_legality() -> None:
    other_fork = FORK_1494.replace("0017R", "0017S")
    illegal = FORK_977.replace("001wr", "001ws").replace("f2f3 d6c5", "f2f5 d6c5")
    rows = list(select_rows(io.StringIO(csv_text(FORK_1494, other_fork, illegal, *ALL)), 1))
    ids = [row.id for row in rows]
    # Корзина «вилка × 1400» заполнена первым — второй с той же темой и рейтингом не берётся;
    # нелегальный ход — тоже; без темы — тоже.
    assert ids == ["0017R", "001wr", "000qP", "001kG", "002Uy"]


def test_rated_elo() -> None:
    assert rated(1500, 0, 1500, solved=True) == 1500 + K_PROVISIONAL // 2
    assert rated(1500, PROVISIONAL, 1500, solved=False) == 1500 - K_STABLE // 2
    # Решил намного более сложный — прибавка больше половины K.
    assert rated(1500, PROVISIONAL, 1900, solved=True) > 1500 + K_STABLE // 2


# --- Импорт и выдача -------------------------------------------------------------------

pytestmark_integration = pytest.mark.integration


async def load(db: Database, *rows: str) -> int:
    async with db.sessionmaker() as session:
        return await import_file(session, io.StringIO(csv_text(*rows)))


async def set_rating(db: Database, user_id: uuid.UUID, rating: int | None) -> None:
    async with db.sessionmaker() as session:
        await session.execute(update(User).where(User.id == user_id).values(puzzle_rating=rating))
        await session.commit()


@pytestmark_integration
async def test_import_is_idempotent(db: Database) -> None:
    assert await load(db, *ALL) == 5
    changed = FORK_1494.replace(",1494,77,95,6647,", ",1510,74,95,7000,")
    assert await load(db, changed) == 1
    async with db.sessionmaker() as session:
        items = list(await session.scalars(select(LibraryPuzzle).order_by(LibraryPuzzle.id)))
    assert len(items) == 5
    fork = next(item for item in items if item.id == "0017R")
    assert (fork.rating, fork.plays) == (1510, 7000)
    assert fork.phase == Phase.MIDDLEGAME


@pytestmark_integration
async def test_practice_serves_library_near_rating(
    db: Database, client: AsyncClient, settings: Settings
) -> None:
    await load(db, *ALL)
    await set_rating(db, settings.default_user_id, 1500)

    resp = await client.get(
        "/api/v1/puzzles/next", params={"mode": "practice", "origin": "lichess"}
    )
    assert resp.status_code == 200
    body = resp.json()
    puzzle = body["puzzle"]
    assert puzzle["lichess_id"] in {"0017R", "002Uy"}  # ближайшие к 1500
    assert body["counts"]["library"] == 5
    assert body["counts"]["puzzle_rating"] == 1500
    # Ход соперника, после которого позиция пазла, — из библиотеки.
    assert puzzle["last_move"]["uci"] in {"e5c4", "c4c3"}
    board = chess.Board(puzzle["last_move"]["fen_before"])
    board.push_uci(puzzle["last_move"]["uci"])
    assert board.fen() == puzzle["fen"]

    second = (
        await client.get("/api/v1/puzzles/next", params={"mode": "practice", "origin": "lichess"})
    ).json()["puzzle"]
    assert second["lichess_id"] != puzzle["lichess_id"]
    assert {puzzle["lichess_id"], second["lichess_id"]} == {"0017R", "002Uy"}

    async with db.sessionmaker() as session:
        copies = list(await session.scalars(select(Puzzle).where(Puzzle.library_id.is_not(None))))
    assert len(copies) == 2
    # В повторение показанные пазлы библиотеки сами не попадают.
    srs = (await client.get("/api/v1/puzzles/next")).json()
    assert srs["puzzle"] is None
    assert srs["counts"]["new"] == 0


@pytestmark_integration
async def test_start_rating_from_games(db: Database, client: AsyncClient) -> None:
    """Без рейтинга в пазлах и без партий — старт 1500."""
    await load(db, *ALL)
    body = (
        await client.get("/api/v1/puzzles/next", params={"mode": "practice", "origin": "lichess"})
    ).json()
    assert body["counts"]["puzzle_rating"] == 1500


@pytestmark_integration
async def test_library_filters_theme_and_phase(
    db: Database, client: AsyncClient, settings: Settings
) -> None:
    await load(db, *ALL)
    await set_rating(db, settings.default_user_id, 1500)

    pin = (
        await client.get("/api/v1/puzzles/next", params={"mode": "practice", "theme": "pin"})
    ).json()
    assert pin["puzzle"]["lichess_id"] == "001kG"
    assert pin["counts"]["library"] == 1

    endgame = (
        await client.get(
            "/api/v1/puzzles/next",
            params={"mode": "practice", "phase": "endgame", "origin": "lichess"},
        )
    ).json()
    assert endgame["puzzle"]["lichess_id"] == "002Uy"
    # Фильтр фазы находит и показанный пазл библиотеки среди своих.
    mine = (
        await client.get(
            "/api/v1/puzzles/next", params={"mode": "rush", "phase": "endgame", "origin": "mine"}
        )
    ).json()
    assert mine["puzzle"] is None

    # Дебют ECO — только свои пазлы.
    eco = (
        await client.get("/api/v1/puzzles/next", params={"mode": "practice", "eco": "B90"})
    ).json()
    assert eco["puzzle"] is None
    assert eco["counts"]["library"] == 0


@pytestmark_integration
async def test_rush_ramps_from_below_rating(
    db: Database, client: AsyncClient, settings: Settings
) -> None:
    await load(db, *ALL)
    await set_rating(db, settings.default_user_id, 1500)

    first = (await client.get("/api/v1/puzzles/next", params={"mode": "rush"})).json()
    assert first["puzzle"]["lichess_id"] == "001wr"  # 1500 − 500 → 977
    # 20 пройденных пазлов: 1000 + 20 × 40 = 1800 → 1941.
    exclude = [str(uuid.uuid4()) for _ in range(20)]
    later = (
        await client.get("/api/v1/puzzles/next", params={"mode": "rush", "exclude": exclude})
    ).json()
    assert later["puzzle"]["lichess_id"] == "001kG"


@pytestmark_integration
async def test_attempt_updates_rating_once(
    db: Database, client: AsyncClient, settings: Settings
) -> None:
    await load(db, FORK_1494)
    await set_rating(db, settings.default_user_id, 1500)
    puzzle = (
        await client.get("/api/v1/puzzles/next", params={"mode": "practice", "origin": "lichess"})
    ).json()["puzzle"]
    url = f"/api/v1/puzzles/{puzzle['id']}/attempt"
    moves = ["d3c4", "b6c4", "d1a4", "d8d7", "a4c4"]

    step = (await client.post(url, json={"moves_uci": moves[:1], "mode": "practice"})).json()
    assert step == {**step, "result": "continue", "reply_uci": "b6c4"}
    done = (await client.post(url, json={"moves_uci": moves, "mode": "practice"})).json()
    assert done["result"] == "solved"
    assert done["rating_delta"] > 0
    assert done["puzzle_rating"] == 1500 + done["rating_delta"]

    # Повторная попытка того же пазла рейтинг не меняет.
    again = (await client.post(url, json={"moves_uci": moves, "mode": "practice"})).json()
    assert again["rating_delta"] is None
    assert again["puzzle_rating"] == done["puzzle_rating"]


@pytestmark_integration
async def test_failed_library_puzzle_goes_to_review(
    db: Database, client: AsyncClient, settings: Settings
) -> None:
    await load(db, FORK_1494)
    await set_rating(db, settings.default_user_id, 1500)
    puzzle = (
        await client.get("/api/v1/puzzles/next", params={"mode": "practice", "origin": "lichess"})
    ).json()["puzzle"]
    failed = (
        await client.post(
            f"/api/v1/puzzles/{puzzle['id']}/attempt",
            json={"moves_uci": ["d1d2"], "mode": "practice"},
        )
    ).json()
    assert failed["result"] == "failed"
    assert failed["rating_delta"] < 0
    assert failed["next_review_at"] is not None

    async with db.sessionmaker() as session:
        await session.execute(
            update(Puzzle).values(next_review_at=datetime(2026, 1, 1, tzinfo=UTC))
        )
        await session.commit()
    srs = (await client.get("/api/v1/puzzles/next")).json()
    assert srs["puzzle"]["id"] == puzzle["id"]
    assert srs["counts"]["due"] == 1


@pytestmark_integration
async def test_themes_include_library(
    db: Database, client: AsyncClient, settings: Settings
) -> None:
    await load(db, *ALL)
    await set_rating(db, settings.default_user_id, 1600)
    body = (await client.get("/api/v1/puzzles/themes")).json()
    by_theme = {row["theme"]: row for row in body["themes"]}
    assert by_theme["fork"] == {"theme": "fork", "total": 0, "due": 0, "solved": 0, "library": 2}
    assert by_theme["rook_endgame"]["library"] == 1
    phases = {row["phase"]: row["library"] for row in body["phases"]}
    assert phases == {"opening": 1, "middlegame": 2, "endgame": 2}
    assert body["puzzle_rating"] == 1600


@pytestmark_integration
async def test_rush_mistake_does_not_schedule_review(
    db: Database, client: AsyncClient, settings: Settings
) -> None:
    await load(db, FORK_1494)
    await set_rating(db, settings.default_user_id, 2000)
    puzzle = (await client.get("/api/v1/puzzles/next", params={"mode": "rush"})).json()["puzzle"]
    failed = (
        await client.post(
            f"/api/v1/puzzles/{puzzle['id']}/attempt",
            json={"moves_uci": ["d1d2"], "mode": "rush"},
        )
    ).json()
    assert failed["result"] == "failed"
    assert failed["next_review_at"] is None
    # Забег рейтинг не меняет.
    assert failed["rating_delta"] is None
    assert failed["puzzle_rating"] == 2000
