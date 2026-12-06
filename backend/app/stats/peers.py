"""Таблицы «я против игроков моего рейтинга» (как Insights у Chess.com): дебют, тактика
(найдено / допущено), эндшпиль. Значения — метрики тренера (`app.coach.metrics`,
`TABLE_METRICS` и фазовая точность) по разобранным партиям фильтра; «Peers» — медиана той же
метрики в группе эталона на последнем рейтинге Chess.com (`app.coach.norms_data`).

Оценка (A–F) — по перцентилю среди группы, но только если у группы есть разброс: эталон —
≈ 5 партий на игрока, и у редких событий (маты, пойманные фигуры, исходы эндшпиля) квартили
после сжатия к среднему почти сливаются — тогда разница в доли процента дала бы F. Поэтому
межквартильный размах должен быть не меньше `MIN_SPREAD` (у долей в разах от медианы), а
квартили расширяются на погрешность значения пользователя (σ² = σ²группы + se²).

Контроль: фильтр или самый частый среди разобранных партий — смешивать рапид с блицем
нечестно и для пользователя, и для сравнения. Группа — ближайшая собранная, даже если
она дальше ±100 (тогда `band_far`): таблица показывает эталон с пометкой, а не прячет его.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from statistics import NormalDist

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import (
    PeerGrade,
    PeerRow,
    PeerSection,
    PeerSectionKey,
    PeerStatsOut,
    PeerUnit,
    StatsFilters,
)
from app.coach.diagnosis import DiagnosisThresholds, Norm, norm_at, percentile
from app.coach.metrics import (
    ALLOWED_PREFIX,
    BRILLIANT,
    ENDGAME_STARTS,
    ENDGAME_THEMES,
    FOUND_PREFIX,
    TACTIC_FAMILIES,
    GameAgg,
    load_game_aggs,
    metric_value,
    spec_for,
)
from app.coach.norms import NORM_FALLBACK, NORM_TIME_CLASSES
from app.coach.norms_data import Band, Norms, load_norms
from app.db.models import GameSource
from app.review.game_rating import TimeClass
from app.stats.queries import user_games

# Эталон — ближайшая группа на любом расстоянии (см. модуль).
_ANY_BAND = DiagnosisThresholds(max_band_distance=10_000)
NEAR_BAND = 100

# Минимальный объём у пользователя: партий (`count`, исходы эндшпиля) или ходов / возможностей.
MIN_GAMES = 5
MIN_CHANCES = 5
MIN_MOVES = 200
MIN_ENDGAME_MOVES = 30


_Q75_Z = NormalDist().inv_cdf(0.75)

# Минимальный межквартильный размах группы для оценки: абсолютный (п. п., очки точности) или
# доля медианы (`count`, `per_100`).
MIN_SPREAD: dict[PeerUnit, float] = {"pct": 3.0, "accuracy": 2.0, "count": 0.15, "per_100": 0.15}
_RELATIVE: frozenset[PeerUnit] = frozenset({"count", "per_100"})


@dataclass(frozen=True, slots=True)
class RowDef:
    key: str
    unit: PeerUnit
    min_n: int


SECTIONS: tuple[tuple[PeerSectionKey, tuple[RowDef, ...]], ...] = (
    (
        "opening",
        (
            RowDef("book_moves", "count", MIN_GAMES),
            RowDef("opening_errors", "count", MIN_GAMES),
            RowDef("accuracy_opening", "accuracy", MIN_ENDGAME_MOVES),
        ),
    ),
    (
        "tactics_found",
        (
            RowDef(f"{FOUND_PREFIX}{BRILLIANT}", "per_100", MIN_MOVES),
            *(RowDef(f"{FOUND_PREFIX}{f}", "pct", MIN_CHANCES) for f in TACTIC_FAMILIES),
        ),
    ),
    (
        "tactics_allowed",
        tuple(RowDef(f"{ALLOWED_PREFIX}{f}", "per_100", MIN_MOVES) for f in TACTIC_FAMILIES),
    ),
    ("endgame_win", tuple(RowDef(f"endgame_win_{s}", "pct", MIN_GAMES) for s in ENDGAME_STARTS)),
    (
        "endgame_theme",
        (
            *(RowDef(f"endgame_acc_{t}", "accuracy", MIN_ENDGAME_MOVES) for t in ENDGAME_THEMES),
            RowDef("accuracy_endgame", "accuracy", MIN_ENDGAME_MOVES),
        ),
    ),
)


def grade(pct: float) -> PeerGrade:
    if pct >= 80:
        return "A"
    if pct >= 60:
        return "B"
    if pct >= 40:
        return "C"
    return "D" if pct >= 20 else "F"


def gradable(norm: Norm, unit: PeerUnit) -> bool:
    """У группы достаточно разброса, чтобы место среди неё что-то значило (см. модуль)."""
    spread = norm.p75 - norm.p25
    need = MIN_SPREAD[unit] * (abs(norm.p50) if unit in _RELATIVE else 1.0)
    return norm.p25 < norm.p50 < norm.p75 and spread >= need


def widened(norm: Norm, se: float | None) -> Norm:
    """Квартили группы, расширенные на погрешность значения пользователя."""
    if not se:
        return norm
    extra = (se * _Q75_Z) ** 2
    lo = (norm.p50 - norm.p25) ** 2 + extra
    hi = (norm.p75 - norm.p50) ** 2 + extra
    return Norm(norm.p50 - lo**0.5, norm.p50, norm.p50 + hi**0.5)


def peer_row(
    row: RowDef, games: Sequence[GameAgg], bands: Sequence[Band], rating: int | None
) -> PeerRow:
    spec = spec_for(row.key)
    assert spec is not None, row.key
    value = metric_value(spec, games)
    enough = value is not None and value.n >= row.min_n
    norm = None if rating is None else norm_at(bands, row.key, rating, _ANY_BAND)
    pct = None
    if enough and norm is not None and value is not None and gradable(norm, row.unit):
        pct = percentile(
            value.value, widened(norm, value.se), higher_better=spec.direction == "higher_better"
        )
    return PeerRow(
        key=row.key,
        value=round(value.value, 2) if enough and value is not None else None,
        n=value.n if value is not None else 0,
        min_n=row.min_n,
        peer=None if norm is None else round(norm.p50, 2),
        percentile=None if pct is None else round(pct, 1),
        grade=None if pct is None else grade(pct),
        direction=spec.direction,
        unit=row.unit,
    )


def build_sections(
    games: Sequence[GameAgg], bands: Sequence[Band], rating: int | None
) -> list[PeerSection]:
    return [
        PeerSection(key=key, rows=[peer_row(r, games, bands, rating) for r in rows])
        for key, rows in SECTIONS
    ]


async def _main_time_class(
    session: AsyncSession, user_id: uuid.UUID, source: GameSource | None
) -> TimeClass | None:
    ug = user_games(user_id, source, None)
    tc = await session.scalar(
        select(ug.c.time_class)
        .where(ug.c.done, ug.c.user_color.is_not(None), ug.c.time_class.is_not(None))
        .group_by(ug.c.time_class)
        .order_by(func.count().desc(), ug.c.time_class)
        .limit(1)
    )
    return tc


async def _chesscom_rating(session: AsyncSession, user_id: uuid.UUID, tc: TimeClass) -> int | None:
    ug = user_games(user_id, GameSource.CHESSCOM, tc)
    rating = await session.scalar(
        select(ug.c.rating)
        .where(ug.c.rating.is_not(None), ug.c.user_color.is_not(None))
        .order_by(ug.c.ts.desc())
        .limit(1)
    )
    return None if rating is None else int(rating)


async def peer_stats(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    source: GameSource | None = None,
    time_class: TimeClass | None = None,
    norms: Norms | None = None,
) -> PeerStatsOut:
    norms = norms or load_norms()
    tc = time_class or await _main_time_class(session, user_id, source)
    games: list[GameAgg] = []
    rating = None
    norm_tc: TimeClass | None = None
    bands: tuple[Band, ...] = ()
    if tc is not None:
        games = await load_game_aggs(session, user_games(user_id, source, tc))
        if source != GameSource.LICHESS:
            norm_tc = NORM_FALLBACK.get(tc, tc)
            assert norm_tc in NORM_TIME_CLASSES
            bands = norms.bands.get(norm_tc, ())
            rating = await _chesscom_rating(session, user_id, tc)
    if rating is None:
        bands = ()
    nearest = (
        None if rating is None else min(bands, key=lambda b: abs(b.center - rating), default=None)
    )
    return PeerStatsOut(
        filters=StatsFilters(source=source, time_class=time_class),
        time_class=tc,
        norm_time_class=norm_tc if bands else None,
        rating=rating,
        band_center=None if nearest is None else nearest.center,
        band_far=nearest is not None
        and rating is not None
        and abs(nearest.center - rating) > NEAR_BAND,
        norms_version=norms.version,
        games=len(games),
        sections=build_sections(games, bands, rating),
    )
