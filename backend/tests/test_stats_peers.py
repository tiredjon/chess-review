"""Таблицы «я против игроков моего рейтинга» (`GET /stats/peers`): агрегаты из БД (книжные
ходы, тактика найдено / допущено, эндшпиль по старту и типу) и сравнение с эталоном."""

import uuid
from datetime import UTC, datetime

import pytest

from app.coach.norms_data import Band, Norms, Quartiles
from app.core.config import Settings
from app.db.models import Analysis, AnalysisStatus, Color, Game, GameSource, Move, User
from app.db.session import Database
from app.review.types import MoveClass, Phase
from app.stats import peers
from app.stats.peers import grade
from tests.conftest import api_client

MIDDLE = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 {n}"
ROOK = "4k3/8/8/8/8/8/4P3/R3K3 w - - 0 {n}"
PAWNS = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 {n}"


def _motifs(
    *, played: str | None = None, missed: str | None = None, refutation: str | None = None
) -> dict[str, list[dict[str, str]]]:
    return {
        "played": [{"type": played}] if played else [],
        "missed": [{"type": missed}] if missed else [],
        "refutation": [{"type": refutation}] if refutation else [],
    }


def _move(
    ply: int,
    cls: MoveClass,
    *,
    phase: Phase = Phase.MIDDLEGAME,
    fen: str = MIDDLE,
    win: float = 50.0,
    best: str = "e2e4",
    **motifs: str,
) -> Move:
    return Move(
        ply=ply,
        san=f"m{ply}",
        uci="e2e4",
        best_uci=best,
        best_san=f"b{ply}",
        fen_before=fen.format(n=(ply + 1) // 2),
        win_before=win,
        win_after=win,
        accuracy=90.0,
        move_class=cls,
        motifs=_motifs(**motifs),
        phase=phase,
    )


def _game_moves() -> list[Move]:
    """Своих ходов белыми — 37: книжный, неточность в дебюте, найденная вилка, зевок с
    упущенной вилкой и отданной сопернику фигурой, блестящий, 22 обычных, 10 в эндшпиле
    (5 ладейных из лучшей позиции, 5 пешечных)."""
    moves = [
        _move(1, MoveClass.BOOK, phase=Phase.OPENING),
        _move(3, MoveClass.INACCURACY, phase=Phase.OPENING),
        _move(5, MoveClass.BEST, played="fork"),
        _move(7, MoveClass.BLUNDER, best="d2d4", missed="fork", refutation="hanging_piece"),
        _move(9, MoveClass.BRILLIANT),
    ]
    ply = 11
    for _ in range(22):
        moves.append(_move(ply, MoveClass.BEST))
        ply += 2
    for k in range(10):
        fen = ROOK if k < 5 else PAWNS
        moves.append(
            _move(ply, MoveClass.BEST, phase=Phase.ENDGAME, fen=fen, win=70.0 if k == 0 else 50.0)
        )
        ply += 2
    return moves


async def _seed(db: Database, *, games: int, source: GameSource = GameSource.CHESSCOM) -> uuid.UUID:
    async with db.sessionmaker() as session:
        user = User(email=f"{uuid.uuid4()}@example.test")
        session.add(user)
        await session.flush()
        for i in range(games):
            g = Game(
                user_id=user.id,
                source=source,
                external_id=f"{user.id}-{i}",
                pgn="*",
                white="me",
                black=f"opp{i}",
                white_elo=1700,
                black_elo=1700,
                result="1-0" if i % 2 else "0-1",
                time_control="600",
                played_at=datetime(2026, 1, 1 + i, tzinfo=UTC),
                user_color=Color.WHITE,
            )
            session.add(g)
            await session.flush()
            session.add(
                Analysis(
                    game_id=g.id,
                    depth=10,
                    status=AnalysisStatus.DONE,
                    white_accuracy=80.0,
                    black_accuracy=70.0,
                    moves=_game_moves(),
                )
            )
        await session.commit()
        return user.id


def _fake_norms() -> Norms:
    band = Band(
        center=1700,
        lo=1600,
        hi=1800,
        players=40,
        games=200,
        moves=8000,
        metrics={
            "book_moves": Quartiles(1.0, 2.0, 3.0, n=40),
            "found:fork": Quartiles(40.0, 60.0, 80.0, n=400),
            "allowed:free_piece": Quartiles(0.4, 0.6, 0.8, n=8000),
        },
    )
    return Norms(version="test", bands={"rapid": (band,)})


def _rows(body: dict[str, object]) -> dict[str, dict[str, object]]:
    sections = body["sections"]
    assert isinstance(sections, list)
    return {r["key"]: r for s in sections for r in s["rows"]}


def test_grade_letters() -> None:
    assert [grade(p) for p in (95, 80, 60, 40, 20, 5)] == ["A", "A", "B", "C", "D", "F"]


@pytest.mark.integration
async def test_peers_on_fixture_games(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(peers, "load_norms", _fake_norms)
    user_id = await _seed(db, games=6)
    async with api_client(settings, user_id) as client:
        response = await client.get("/api/v1/stats/peers")
    assert response.status_code == 200
    body = response.json()
    # Контроль без фильтра — самый частый у разобранных партий.
    assert (body["time_class"], body["norm_time_class"]) == ("rapid", "rapid")
    assert (body["rating"], body["band_center"], body["band_far"]) == (1700, 1700, False)
    assert body["games"] == 6
    assert [s["key"] for s in body["sections"]] == [
        "opening",
        "tactics_found",
        "tactics_allowed",
        "endgame_win",
        "endgame_theme",
    ]
    rows = _rows(body)
    assert rows["book_moves"]["value"] == 1.0
    assert (rows["book_moves"]["peer"], rows["book_moves"]["grade"]) == (2.0, "D")
    assert rows["opening_errors"]["value"] == 1.0
    assert rows["opening_errors"]["peer"] is None
    fork = rows["found:fork"]
    # Найдено 6 вилок из 12 возможностей; 50 % — между p25 и p50 группы.
    assert (fork["value"], fork["n"], fork["unit"]) == (50.0, 12, "pct")
    assert fork["percentile"] == pytest.approx(37.5)
    assert fork["grade"] == "D"
    assert rows["found:brilliant"]["value"] == pytest.approx(100 * 6 / 222, abs=0.01)
    assert rows["allowed:free_piece"]["value"] == pytest.approx(100 * 6 / 222, abs=0.01)
    assert rows["allowed:free_piece"]["grade"] == "F"
    assert rows["allowed:fork"]["value"] == 0.0
    # Мало возможностей — значение скрыто, объём виден.
    assert rows["found:pin"]["value"] is None
    assert rows["endgame_win_better"]["value"] == 50.0
    assert rows["endgame_win_equal"]["value"] is None
    assert rows["endgame_acc_rook"]["value"] == 90.0
    assert rows["endgame_acc_pawn"]["value"] == 90.0
    assert rows["endgame_acc_queen"]["value"] is None
    assert rows["accuracy_endgame"]["value"] == 90.0


@pytest.mark.integration
async def test_peers_without_norms_for_lichess(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(peers, "load_norms", _fake_norms)
    user_id = await _seed(db, games=6, source=GameSource.LICHESS)
    async with api_client(settings, user_id) as client:
        body = (await client.get("/api/v1/stats/peers?source=lichess&time_class=rapid")).json()
    assert body["filters"] == {"source": "lichess", "time_class": "rapid"}
    assert body["rating"] is None
    assert body["band_center"] is None
    rows = _rows(body)
    assert rows["book_moves"]["value"] == 1.0
    assert all(r["peer"] is None and r["grade"] is None for r in rows.values())


@pytest.mark.integration
async def test_peers_without_games(settings: Settings, db: Database) -> None:
    user_id = await _seed(db, games=0)
    async with api_client(settings, user_id) as client:
        body = (await client.get("/api/v1/stats/peers")).json()
    assert body["time_class"] is None
    assert body["games"] == 0
    assert all(r["value"] is None for r in _rows(body).values())


def test_grade_needs_spread_and_widens_by_user_error() -> None:
    from app.coach.diagnosis import Norm  # noqa: PLC0415
    from app.stats.peers import gradable, widened  # noqa: PLC0415

    # Квартили слились после сжатия — оценки нет.
    assert not gradable(Norm(97.2, 97.3, 97.4), "pct")
    assert not gradable(Norm(10.0, 10.0, 10.0), "pct")
    assert gradable(Norm(80.0, 90.0, 92.0), "pct")
    # Для `count` / `per_100` — доля медианы.
    assert not gradable(Norm(0.02, 0.021, 0.022), "per_100")
    assert gradable(Norm(0.5, 0.6, 0.8), "per_100")
    w = widened(Norm(40.0, 50.0, 60.0), 0.0)
    assert (w.p25, w.p75) == (40.0, 60.0)
    w = widened(Norm(40.0, 50.0, 60.0), 10.0)
    assert w.p50 == 50.0
    assert w.p25 < 40.0
    assert w.p75 > 60.0
