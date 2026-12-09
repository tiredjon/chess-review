"""Схемы запросов и ответов API v1 (SPEC §8)."""

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, computed_field

from app.core.config import AnalysisMode
from app.db.accuracy import pick_accuracy
from app.db.models import AnalysisRunner, AnalysisStatus, Color, GameSource, ImportStatus
from app.review.clock import TimeControl, clock_before, parse_time_control, time_flags
from app.review.game_rating import TimeClass, game_rating, group_accuracy, time_class
from app.review.thresholds import PUZZLE_MAX_PLAYER_MOVES
from app.review.types import MoveClass, Phase

# Вставленный PGN: ~1 МБ — это сотни партий, больше через этот эндпоинт не нужно.
PGN_MAX_CHARS = 1_000_000


class PgnImportIn(BaseModel):
    pgn: str = Field(min_length=1, max_length=PGN_MAX_CHARS)


# Ники Lichess и Chess.com: латиница, цифры, «_» и «-».
Username = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{2,50}$")]


class LichessImportIn(BaseModel):
    username: Username
    # Последние `max` партий (классические шахматы, без вариантов).
    max: int = Field(default=100, ge=1, le=1000)


class ChessComImportIn(BaseModel):
    username: Username
    # Календарные месяцы, считая текущий.
    months: int = Field(default=3, ge=1, le=24)


Lang = Literal["ru", "en"]
# Пароль: длина ограничена и сверху — argon2 на мегабайтной строке это DoS.
Password = Annotated[str, Field(min_length=8, max_length=128)]


class RegisterIn(BaseModel):
    email: EmailStr = Field(max_length=320)
    password: Password
    # Язык, выбранный гостем на странице входа; None — по умолчанию (ru).
    lang: Lang | None = None


class LoginIn(BaseModel):
    email: str = Field(min_length=1, max_length=320)
    password: str = Field(min_length=1, max_length=128)


class ProfileIn(BaseModel):
    """Изменяются только переданные поля; ник `null` или "" — удалить."""

    lang: Lang | None = None
    lichess_username: Username | Literal[""] | None = None
    chesscom_username: Username | Literal[""] | None = None
    # Автоимпорт с Chess.com: новые партии импортируются и разбираются сами.
    chesscom_auto_sync: bool | None = None


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    lang: Lang
    lichess_username: str | None
    chesscom_username: str | None
    chesscom_auto_sync: bool
    chesscom_synced_at: datetime | None
    created_at: datetime


class AuthOut(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    # Секунд до истечения access-токена.
    expires_in: int
    user: UserOut


class StreamTokenOut(BaseModel):
    """Токен для `GET /analyses/{id}/events?token=` (EventSource не умеет заголовки)."""

    token: str
    expires_in: int


class AnalyzeIn(BaseModel):
    # Режим анализа: быстрый / оптимальный / максимальная точность (глубина и MultiPV из
    # настроек). None — оптимальный.
    mode: AnalysisMode | None = None
    # Явная глубина перекрывает глубину режима.
    depth: int | None = Field(default=None, ge=1, le=30)


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Progress(BaseModel):
    """Проанализировано позиций из total (повторы позиций считаются один раз)."""

    done: int
    total: int


class AnalysisSummary(ORMModel):
    id: uuid.UUID
    status: AnalysisStatus
    depth: int
    multipv: int = 2
    # Где считались оценки: воркер или Stockfish WASM в браузере (сессия 11).
    runner: AnalysisRunner = AnalysisRunner.SERVER
    # Точность по формуле Lichess.
    white_accuracy: float | None
    black_accuracy: float | None
    # Точность «как у Chess.com» (`review/cc_accuracy.py`); у старых анализов может не быть.
    cc_white_accuracy: float | None = None
    cc_black_accuracy: float | None = None
    created_at: datetime
    finished_at: datetime | None


class MoveOut(ORMModel):
    """Ход с разбором. Оценки — с точки зрения игрока, делающего ход (SPEC §4.1);
    `mate_after == 0` — ход ставит мат. Формат `pv`/`multipv`/`reply_pv`/`motifs` —
    в app/workers/serialize.py."""

    id: int
    ply: int
    san: str
    uci: str
    fen_before: str
    eval_before_cp: int | None
    eval_after_cp: int | None
    mate_before: int | None
    mate_after: int | None
    win_before: float
    win_after: float
    accuracy: float
    move_class: MoveClass = Field(serialization_alias="class")
    is_miss: bool
    best_uci: str | None
    best_san: str | None
    pv: list[Any] | None
    multipv: list[Any] | None
    reply_pv: list[Any] | None
    motifs: dict[str, Any] | None
    phase: Phase

    @computed_field  # type: ignore[prop-decorator]
    @property
    def color(self) -> Color:
        return Color.WHITE if self.fen_before.split()[1] == "w" else Color.BLACK

    @computed_field  # type: ignore[prop-decorator]
    @property
    def fullmove(self) -> int:
        return int(self.fen_before.split()[5])


class AnalysisOut(AnalysisSummary):
    game_id: uuid.UUID
    engine_version: str | None
    # {"white": {"opening": 91.2, "middlegame": …, "endgame": null}, "black": {…}}
    phase_accuracy: dict[str, Any] | None
    error: str | None
    error_code: str | None = None
    started_at: datetime | None
    # Только у queued/running, если воркер уже сообщил прогресс.
    progress: Progress | None = None
    # Только у done.
    moves: list[MoveOut] = []


class GameRating(BaseModel):
    white: int | None
    black: int | None


class GroupAccuracy(BaseModel):
    """Средняя точность игроков с рейтингом и контролем каждого из игроков партии."""

    white: float | None
    black: float | None


class GameOut(ORMModel):
    id: uuid.UUID
    source: GameSource
    white: str
    black: str
    white_elo: int | None
    black_elo: int | None
    result: str
    time_control: str | None
    played_at: datetime | None
    user_color: Color | None
    opening_eco: str | None
    opening_name: str | None
    # Точность по версии площадки (Chess.com), если там партию разбирали.
    source_white_accuracy: float | None
    source_black_accuracy: float | None
    created_at: datetime
    # Последний анализ партии.
    analysis: AnalysisSummary | None = None

    def accuracy_of(self, color: Color) -> float | None:
        """Точность для показа (порядок источников — `app/db/accuracy.py`)."""
        picked = pick_accuracy(self, self.analysis, color)
        return None if picked is None else picked[0]

    @computed_field  # type: ignore[prop-decorator]
    @property
    def game_rating(self) -> GameRating | None:
        """Рейтинг партии по точности и рейтингам игроков, как «Game Rating» Chess.com;
        None — точности нет."""
        white, black = self.accuracy_of(Color.WHITE), self.accuracy_of(Color.BLACK)
        if white is None and black is None:
            return None
        tc = time_class(self.time_control)
        # Рейтинги — опора оценки, но только на шкале Chess.com (у Lichess шкала другая).
        own = self.source == GameSource.CHESSCOM
        white_elo, black_elo = (self.white_elo, self.black_elo) if own else (None, None)
        return GameRating(
            white=None
            if white is None
            else game_rating(white, tc, rating=white_elo, opponent_rating=black_elo),
            black=None
            if black is None
            else game_rating(black, tc, rating=black_elo, opponent_rating=white_elo),
        )

    @computed_field  # type: ignore[prop-decorator]
    @property
    def group_accuracy(self) -> GroupAccuracy | None:
        """Сравнение с рейтинговой группой (кривые `review/game_rating.py`). Только рейтинги
        Chess.com и только к точности «как у Chess.com» (официальной или нашей)."""
        if self.source != GameSource.CHESSCOM:
            return None

        def expected(color: Color) -> float | None:
            picked = pick_accuracy(self, self.analysis, color)
            if picked is None or picked[1] == "lichess":
                return None
            elo = self.white_elo if color == Color.WHITE else self.black_elo
            return group_accuracy(elo, self.time_control)

        white, black = expected(Color.WHITE), expected(Color.BLACK)
        return None if white is None and black is None else GroupAccuracy(white=white, black=black)


_FEN_SIDE_RE = re.compile(r'\[FEN "\S+ ([wb])\b')


class PlyClock(BaseModel):
    """Часы на полуходе (сотые секунды): остаток после хода и потрачено на него; флаги —
    `app/review/clock.py` (цейтнот перед ходом, быстрый ход, долгое раздумье)."""

    clock_cs: int | None
    spent_cs: int | None
    trouble: bool
    fast: bool
    long: bool


class PlayerClock(BaseModel):
    moves: int
    avg_spent_cs: int | None
    # Самое долгое раздумье: полуход (с 1) и потрачено.
    longest_ply: int | None
    longest_spent_cs: int | None
    trouble_moves: int
    # Первый ход в цейтноте; None — в цейтнот не попадал.
    first_trouble_ply: int | None


class GameClockOut(BaseModel):
    base_cs: int
    increment_cs: int
    plies: list[PlyClock]
    white: PlayerClock
    black: PlayerClock


def _player_clock(plies: list[PlyClock], parity: int) -> PlayerClock:
    own = [(index + 1, ply) for index, ply in enumerate(plies) if index % 2 == parity]
    spent = [(number, ply.spent_cs) for number, ply in own if ply.spent_cs is not None]
    longest = max(spent, key=lambda item: item[1], default=None)
    trouble = [number for number, ply in own if ply.trouble]
    return PlayerClock(
        moves=len(own),
        avg_spent_cs=round(sum(value for _, value in spent) / len(spent)) if spent else None,
        longest_ply=longest[0] if longest else None,
        longest_spent_cs=longest[1] if longest else None,
        trouble_moves=len(trouble),
        first_trouble_ply=trouble[0] if trouble else None,
    )


def game_clock_out(
    control: TimeControl,
    clocks: list[int | None],
    spent: list[int | None],
    *,
    white_first: bool = True,
) -> GameClockOut:
    plies = []
    for index, (clock, used) in enumerate(zip(clocks, spent, strict=True)):
        flags = time_flags(clock_before(clocks, control, index + 1), used, control)
        plies.append(
            PlyClock(
                clock_cs=clock,
                spent_cs=used,
                trouble=flags.trouble,
                fast=flags.fast,
                long=flags.long,
            )
        )
    return GameClockOut(
        base_cs=control.base_cs,
        increment_cs=control.increment_cs,
        plies=plies,
        white=_player_clock(plies, 0 if white_first else 1),
        black=_player_clock(plies, 1 if white_first else 0),
    )


class GameDetail(GameOut):
    pgn: str
    analysis: AnalysisOut | None = None
    clocks: list[int | None] | None = Field(default=None, exclude=True)
    move_times: list[int | None] | None = Field(default=None, exclude=True)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def clock(self) -> GameClockOut | None:
        """Время на ход по `%clk`; None — в партии нет часов (`app/review/clock.py`)."""
        control = parse_time_control(self.time_control)
        if control is None or self.clocks is None or self.move_times is None:
            return None
        if len(self.clocks) != len(self.move_times):
            return None
        # Партия из позиции с ходом чёрных: первый полуход — их.
        start = _FEN_SIDE_RE.search(self.pgn)
        white_first = start is None or start[1] == "w"
        return game_clock_out(control, self.clocks, self.move_times, white_first=white_first)


class GamePage(BaseModel):
    items: list[GameOut]
    # Передать в `cursor`, чтобы получить следующую страницу; None — страниц больше нет.
    next_cursor: str | None


class ImportJobOut(ORMModel):
    """Импорт партий. `fetched` = `imported` (новые) + `skipped` (варианты, партии
    без ходов, ошибки PGN) + уже бывшие в базе."""

    job_id: uuid.UUID = Field(validation_alias="id")
    source: GameSource
    username: str
    max_games: int | None
    months: int | None
    status: ImportStatus
    fetched: int
    imported: int
    skipped: int
    error: str | None
    error_code: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None


ExplainLang = Literal["ru", "en"]


class ExplainIn(BaseModel):
    # None — язык пользователя.
    lang: ExplainLang | None = None


class MoveExplanationOut(BaseModel):
    move_id: int
    ply: int
    text: str
    # "template" — шаблонное объяснение без LLM, иначе имя провайдера.
    provider: str
    cached: bool


class SummaryOut(BaseModel):
    analysis_id: uuid.UUID
    # 3–5 пунктов, по строке на пункт, каждый начинается с «- ».
    text: str
    provider: str
    cached: bool


# --- Статистика (GET /stats/me) ---

AccuracyKindOut = Literal["official", "cc", "lichess"]
GameOutcome = Literal["win", "draw", "loss"]


class StatsFilters(BaseModel):
    source: GameSource | None
    time_class: TimeClass | None


class StatsTotals(BaseModel):
    """Партии за пользователя (с известным цветом) после фильтров."""

    games: int
    # Партии без цвета пользователя (вставленный PGN без его ника) — в статистику не входят.
    games_without_color: int
    # С готовым анализом: по ним считаются фазы, классы ходов и мотивы.
    analyzed: int
    wins: int
    draws: int
    losses: int
    # Средняя показываемая точность (см. `app/db/accuracy.py`) и по скольким партиям.
    accuracy: float | None
    with_accuracy: int


class AccuracyPoint(BaseModel):
    game_id: uuid.UUID
    played_at: datetime | None
    accuracy: float
    # Рейтинг пользователя в партии и средняя точность его рейтинговой группы (только
    # Chess.com и точность «как у Chess.com»); скользящее среднее группы — как у точности.
    rating: int | None = None
    group_accuracy: float | None = None
    group_moving_avg: float | None = None
    # Откуда точность: официальная Chess.com, наша «как у Chess.com» или формула Lichess.
    kind: AccuracyKindOut
    # Скользящее среднее по последним `window` партиям (включая эту).
    moving_avg: float
    opponent: str
    outcome: GameOutcome | None
    time_class: TimeClass
    color: Color


class AccuracySeries(BaseModel):
    window: int
    # Старые первыми; не больше последних STATS_MAX_POINTS партий.
    points: list[AccuracyPoint]


class OpeningStat(BaseModel):
    eco: str | None
    name: str
    games: int
    wins: int
    draws: int
    losses: int
    accuracy: float | None


class OpeningsStats(BaseModel):
    white: list[OpeningStat]
    black: list[OpeningStat]


class PhaseStat(BaseModel):
    phase: Phase
    # Средняя точность фазы по формуле Lichess (как в обзоре партии).
    accuracy: float | None
    games: int


class ClassStat(BaseModel):
    # Класс хода или "miss" (флаг поверх класса).
    move_class: MoveClass | Literal["miss"] = Field(serialization_alias="class")
    count: int
    per_game: float
    # Доля среди всех ходов пользователя, %.
    share: float


class ClassesStats(BaseModel):
    games: int
    moves: int
    items: list[ClassStat]


class MotifExample(BaseModel):
    game_id: uuid.UUID
    move_id: int
    ply: int
    fullmove: int
    color: Color
    san: str
    move_class: MoveClass = Field(serialization_alias="class")
    is_miss: bool
    played_at: datetime | None
    opponent: str


class MotifStat(BaseModel):
    type: str
    # Ходов-ошибок, где мотив был в опровержении или упущен.
    count: int
    examples: list[MotifExample]


class BrilliantMove(BaseModel):
    """Блестящий ход пользователя: ссылка на ход в разборе и позиция для миниатюры."""

    game_id: uuid.UUID
    move_id: int
    ply: int
    fullmove: int
    color: Color
    san: str
    uci: str
    fen_before: str
    played_at: datetime | None
    opponent: str
    time_class: TimeClass
    outcome: GameOutcome | None


class BrilliantStats(BaseModel):
    # Всего блестящих ходов и в скольких партиях (после фильтров).
    count: int
    games: int
    # Новые первыми; не больше BRILLIANT_LIMIT.
    moves: list[BrilliantMove]


class RatingGroupStat(BaseModel):
    """Точность пользователя против средней у игроков его рейтинга — по партиям Chess.com
    одного контроля, где известны и точность («как у Chess.com»), и рейтинг."""

    time_class: TimeClass
    games: int
    # Средний рейтинг пользователя в этих партиях.
    rating: int
    accuracy: float
    group_accuracy: float


ClockBucket = Literal["over_half", "quarter_half", "tenth_quarter", "under_tenth"]


class ClockBucketStat(BaseModel):
    """Ходы по остатку на часах перед ходом (доля базы): > 50 %, 25–50 %, 10–25 %, < 10 %
    (последнее — цейтнот)."""

    bucket: ClockBucket
    moves: int
    accuracy: float | None
    # Ошибок (mistake + blunder) на 100 ходов.
    errors_per_100: float | None


class PhaseTimeStat(BaseModel):
    phase: Phase
    moves: int
    avg_spent_cs: int | None


class TimeStats(BaseModel):
    """Время на ход (`app/review/clock.py`): только разобранные партии с часами."""

    games: int
    moves: int
    # Партий, в которых пользователь хоть раз ходил в цейтноте.
    trouble_games: int
    buckets: list[ClockBucketStat]
    phases: list[PhaseTimeStat]
    # Ошибки (mistake + blunder): всего, в цейтноте и «поспешные» — быстрый ход вне цейтнота.
    errors: int
    trouble_errors: int
    hasty_errors: int


class StatsOut(BaseModel):
    filters: StatsFilters
    totals: StatsTotals
    accuracy: AccuracySeries
    openings: OpeningsStats
    phases: list[PhaseStat]
    classes: ClassesStats
    motifs: list[MotifStat]
    brilliant: BrilliantStats
    rating_groups: list[RatingGroupStat] = []
    time: TimeStats | None = None


# --- Сравнение с игроками своего рейтинга (GET /stats/peers) ---

PeerGrade = Literal["A", "B", "C", "D", "F"]
PeerUnit = Literal["count", "pct", "per_100", "accuracy"]
PeerSectionKey = Literal[
    "opening", "tactics_found", "tactics_allowed", "endgame_win", "endgame_theme"
]


class PeerRow(BaseModel):
    """Строка таблицы. `value: null` — данных у пользователя мало (меньше `min_n`);
    `peer` — медиана группы эталона (null — эталона нет); `grade` — по перцентилю среди
    группы (A ≥ 80, B ≥ 60, C ≥ 40, D ≥ 20, иначе F)."""

    key: str
    value: float | None
    n: int
    min_n: int
    peer: float | None
    percentile: float | None
    grade: PeerGrade | None
    direction: Literal["higher_better", "lower_better"]
    unit: PeerUnit


class PeerSection(BaseModel):
    key: PeerSectionKey
    rows: list[PeerRow]


class PeerStatsOut(BaseModel):
    """`time_class` — контроль сравнения (фильтр или самый частый у разобранных партий;
    null — разобранных партий нет). `rating` — последний рейтинг Chess.com в этом контроле;
    `band_center` — группа эталона, `band_far` — она дальше ±100 от рейтинга (эталон собран
    не для всех рейтингов). У Lichess эталона нет: `peer` и `grade` пусты."""

    filters: StatsFilters
    time_class: TimeClass | None
    norm_time_class: TimeClass | None
    rating: int | None
    band_center: int | None
    band_far: bool
    norms_version: str
    games: int
    sections: list[PeerSection]


# --- Пазлы (GET /puzzles/next, POST /puzzles/{id}/attempt) ---

UciMove = Annotated[str, Field(pattern=r"^[a-h][1-8][a-h][1-8][qrbn]?$")]
PuzzleMode = Literal["srs", "practice", "rush"]
# Тема — тип мотива (`common.motifs`) или `only_move` / `mate_in_n`; дебют — код ECO.
PuzzleTheme = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,31}$")]
PuzzleEco = Annotated[str, Field(pattern=r"^[A-Za-z0-9]{1,8}$")]
# Откуда пазлы: `mine` — из своих партий, `lichess` — библиотека Lichess; без фильтра — оба.
PuzzleOrigin = Literal["mine", "lichess"]


class PuzzleSource(BaseModel):
    """Ошибка в партии, из которой сделан пазл (ссылка на ход в разборе)."""

    game_id: uuid.UUID
    ply: int
    fullmove: int
    san: str
    move_class: MoveClass = Field(serialization_alias="class")
    is_miss: bool
    opponent: str
    played_at: datetime | None


class PuzzleLastMove(BaseModel):
    """Ход соперника, после которого возникла позиция пазла: показать его анимацией."""

    uci: str
    san: str
    fen_before: str


class PuzzleOut(BaseModel):
    id: uuid.UUID
    fen: str
    # Сторона игрока (на ходу в `fen`).
    color: Color
    themes: list[str]
    # Ходов игрока в решении.
    player_moves: int
    # Подсказка «показать фигуру»: поле, с которого ходит игрок, на каждый его ход.
    hints: list[str]
    box: int
    attempts: int
    next_review_at: datetime | None
    last_move: PuzzleLastMove | None
    source: PuzzleSource | None
    # Пазл библиотеки Lichess: его id (ссылка lichess.org/training/{id}).
    lichess_id: str | None = None
    # Рейтинг пазла: у библиотеки — Lichess, у своего — оценка по рейтингу в той партии.
    rating: int | None = None


class PuzzleCounts(BaseModel):
    # Пора повторить / новые (ещё не решались) / всего — среди пазлов под фильтрами запроса
    # (без фильтров — все пазлы пользователя).
    due: int
    new: int
    total: int
    # Решённых подряд (последние завершённые попытки).
    streak: int
    # Ближайшее будущее повторение, если сейчас повторять нечего.
    next_review_at: datetime | None
    # Пазлов библиотеки Lichess под фильтрами (0 — не импортирована или фильтр по дебюту).
    library: int = 0
    # Рейтинг пользователя в пазлах (до первой попытки — стартовый, по рейтингу партий).
    puzzle_rating: int | None = None


class PuzzleNextOut(BaseModel):
    # None — на сейчас пазлов нет.
    puzzle: PuzzleOut | None
    counts: PuzzleCounts


class AttemptIn(BaseModel):
    """Ходы попытки с начала пазла: ход игрока, ответ соперника (из ответа API), …"""

    moves_uci: list[UciMove] = Field(max_length=2 * PUZZLE_MAX_PLAYER_MOVES)
    # Подсказка использована: решение засчитывается, но коробка не растёт.
    hint_used: bool = False
    # «Показать решение»: попытка завершается как нерешённая.
    gave_up: bool = False
    # `srs` меняет коробку и дату повторения; `practice` / `rush` только пишут попытку.
    mode: PuzzleMode = "srs"


class AttemptOut(BaseModel):
    """`continue` — ход верный, соперник отвечает `reply_uci`; `solved` / `failed` — попытка
    завершена и записана: `expected_uci` — верный ход там, где ошибся игрок."""

    result: Literal["continue", "solved", "failed"]
    reply_uci: str | None = None
    expected_uci: str | None = None
    # Только у завершённой попытки.
    solution_uci: list[str] | None = None
    solution_san: list[str] | None = None
    box: int | None = None
    next_review_at: datetime | None = None
    streak: int | None = None
    # Рейтинг пользователя после попытки; изменение — у первой попытки пазла вне забега.
    puzzle_rating: int | None = None
    rating_delta: int | None = None


class PuzzleFilters(BaseModel):
    """Фильтры тренировки: только заданные поля; работают во всех режимах."""

    model_config = ConfigDict(extra="forbid")

    theme: PuzzleTheme | None = None
    phase: Phase | None = None
    eco: PuzzleEco | None = None
    origin: PuzzleOrigin | None = None


class PuzzleThemeStat(BaseModel):
    theme: str
    total: int
    # Пазлов этой темы в библиотеке Lichess.
    library: int = 0
    # Пора повторить (`next_review_at` наступил).
    due: int
    # Последняя попытка решена.
    solved: int


class PuzzlePhaseStat(BaseModel):
    phase: Phase
    total: int
    solved: int
    library: int = 0


class PuzzleOpeningStat(BaseModel):
    eco: str
    name: str | None
    total: int


class PuzzleThemesOut(BaseModel):
    """Числа для выбора темы, фазы хода-источника и дебюта партии (`GET /puzzles/themes`)."""

    themes: list[PuzzleThemeStat]
    # Всегда три фазы по порядку партии, у пустой — нули.
    phases: list[PuzzlePhaseStat]
    openings: list[PuzzleOpeningStat]
    # Рейтинг пользователя в пазлах библиотеки (None — ещё не решал).
    puzzle_rating: int | None = None


RushVariant = Literal["3min", "5min", "survival"]


class RushRunIn(BaseModel):
    """Итог забега. Счёт сверяется с `rush`-попытками за время забега + минута."""

    model_config = ConfigDict(extra="forbid")

    variant: RushVariant
    score: int = Field(ge=0, le=1000)
    mistakes: int = Field(ge=0, le=3)
    duration_s: int = Field(ge=0, le=3 * 3600)
    filters: PuzzleFilters = PuzzleFilters()


class RushRunOut(BaseModel):
    id: int
    # Рекорд по варианту с учётом этого забега.
    best: int
    is_best: bool


class RushRunItem(BaseModel):
    id: int
    score: int
    mistakes: int
    duration_s: int
    filters: PuzzleFilters
    created_at: datetime


class RushOut(BaseModel):
    # None — забегов по варианту ещё не было.
    best: int | None
    recent: list[RushRunItem]


# --- Движок: анализ в браузере и режим исследования (сессия 11) ---


class ExternalLineIn(BaseModel):
    """Линия движка: оценка за сторону на ходу (как в UCI) — ровно одно из cp / mate."""

    cp: int | None = None
    mate: int | None = None
    pv: list[UciMove] = Field(min_length=1, max_length=64)


class ExternalEvalIn(BaseModel):
    """Оценка позиции — тот же формат, что в кэше `position_evals`."""

    depth: int = Field(ge=0, le=99)
    lines: list[ExternalLineIn] = Field(min_length=1, max_length=5)


class BrowserAnalysisIn(BaseModel):
    """Оценки всех позиций партии (после 0, 1, … полуходов); null — только у позиций
    без ходов (мат, пат)."""

    depth: int = Field(ge=1, le=40)
    multipv: int = Field(default=2, ge=1, le=5)
    # Например «Stockfish 19 lite (WASM)».
    engine: str = Field(min_length=1, max_length=64)
    positions: list[ExternalEvalIn | None] = Field(min_length=1, max_length=2000)


class PuzzleProbeOut(BaseModel):
    """Позиция для проверки пазла: MultiPV=2, если лучший ход движка — `move`
    (иначе одна линия), как `Analyzer.analyse(..., played={move})`."""

    fen: str
    move: str


class BrowserAnalysisOut(BaseModel):
    analysis: AnalysisOut
    # Посчитать в браузере и прислать в `POST /analyses/{id}/browser-puzzles`.
    puzzle_probes: list[PuzzleProbeOut]


class ProbeResultIn(BaseModel):
    fen: str = Field(min_length=1, max_length=100)
    move: UciMove
    eval: ExternalEvalIn


class BrowserPuzzlesIn(BaseModel):
    probes: list[ProbeResultIn] = Field(max_length=500)


class BrowserPuzzlesOut(BaseModel):
    # Пазлов из этого анализа (новых и уже бывших).
    puzzles: int


class AnalysisPresetOut(BaseModel):
    depth: int
    multipv: int


class EngineConfigOut(BaseModel):
    analysis_depth: int
    analysis_multipv: int
    # Режимы анализа: fast / balanced / max.
    presets: dict[AnalysisMode, AnalysisPresetOut]
    # Меньшая глубина анализа из браузера не принимается.
    browser_min_depth: int
    explore_depth: int


class ExploreIn(BaseModel):
    fen: str = Field(min_length=1, max_length=100)


class ExploreLineOut(BaseModel):
    """Оценка — за сторону на ходу в `fen`; `pv` — `[{uci, san}]`."""

    cp: int | None
    mate: int | None
    pv: list[dict[str, str]]


class ExploreOut(BaseModel):
    fen: str
    depth: int
    # Пусто — позиция финальная (мат или ничья по правилам).
    lines: list[ExploreLineOut]


class ClassifyIn(BaseModel):
    """Ход в режиме исследования: позиция до хода, ход и оценки позиций до и после (любым
    движком, формат — как в `browser-analysis`). Класс считает тот же `review/classify.py`."""

    fen: str = Field(min_length=1, max_length=100)
    move: UciMove
    before: ExternalEvalIn
    # None — после хода у соперника нет ходов (мат, пат).
    after: ExternalEvalIn | None
    # Класс предыдущего хода (соперника) — для «упущения»; и позиция перед ним — для жертв.
    previous: MoveClass | None = None
    prior_fen: str | None = Field(default=None, max_length=100)


class ClassifyOut(BaseModel):
    move_class: MoveClass = Field(serialization_alias="class")
    is_miss: bool
    best_uci: str | None
    best_san: str | None
    # Оценки — за сделавшего ход (как у `MoveOut`).
    eval_before_cp: int | None
    eval_after_cp: int | None
    mate_before: int | None
    mate_after: int | None
    accuracy: float
