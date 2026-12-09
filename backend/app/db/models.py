"""ORM-модели (SPEC §7).

Перечисления хранятся строками с CHECK-ограничением, а не нативными PG enum:
так новые значения добавляются обычной миграцией без ALTER TYPE.
"""

import uuid
from datetime import date, datetime
from enum import StrEnum
from typing import Any

import sqlalchemy as sa
from sqlalchemy import ForeignKey, Index, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.review.types import MoveClass, Phase


class GameSource(StrEnum):
    LICHESS = "lichess"
    CHESSCOM = "chesscom"
    PGN = "pgn"


class Color(StrEnum):
    WHITE = "white"
    BLACK = "black"


class AnalysisStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"


class AnalysisRunner(StrEnum):
    """Где считались оценки: пул Stockfish воркера или движок в браузере пользователя."""

    SERVER = "server"
    BROWSER = "browser"


class CourseStatus(StrEnum):
    QUEUED = "queued"
    BUILDING = "building"
    READY = "ready"
    FAILED = "failed"


class ImportStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"


def str_enum(enum_cls: type[StrEnum], name: str) -> sa.Enum:
    return sa.Enum(
        enum_cls,
        name=name,
        native_enum=False,
        create_constraint=True,
        length=16,
        values_callable=lambda e: [m.value for m in e],
    )


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(320), unique=True)
    # argon2; None — войти нельзя (dev-пользователь до регистрации владельца).
    password_hash: Mapped[str | None] = mapped_column(String(255))
    lichess_username: Mapped[str | None] = mapped_column(String(64))
    chesscom_username: Mapped[str | None] = mapped_column(String(64))
    # Автоимпорт с Chess.com (`app/workers/sync.py`): с этого момента новые партии
    # импортируются и разбираются сами; None — выключен.
    chesscom_auto_sync_since: Mapped[datetime | None]
    chesscom_synced_at: Mapped[datetime | None]
    lang: Mapped[str] = mapped_column(String(8), default="ru", server_default="ru")
    # Рейтинг в пазлах библиотеки Lichess (`app/puzzles/library.py`): None — ещё не решал,
    # стартовый берётся из рейтинга партий; `puzzle_rated` — сколько попыток его меняли.
    puzzle_rating: Mapped[int | None]
    puzzle_rated: Mapped[int] = mapped_column(default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    games: Mapped[list["Game"]] = relationship(back_populates="user", passive_deletes=True)

    @property
    def chesscom_auto_sync(self) -> bool:
        return self.chesscom_auto_sync_since is not None


class RefreshToken(Base):
    """Refresh-токен (в cookie — сам токен, здесь — его sha256). Токены одного входа
    образуют цепочку `family_id`: обновление заменяет токен следующим, выход и повтор
    заменённого токена отзывают всю цепочку."""

    __tablename__ = "refresh_tokens"
    __table_args__ = (Index("ix_refresh_tokens_family_id", "family_id"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    family_id: Mapped[uuid.UUID]
    expires_at: Mapped[datetime]
    # Заменён следующим токеном цепочки (при обновлении).
    replaced_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Game(Base):
    __tablename__ = "games"
    __table_args__ = (
        UniqueConstraint("source", "external_id", "user_id"),
        Index("ix_games_user_id_played_at", "user_id", "played_at", "id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    source: Mapped[GameSource] = mapped_column(str_enum(GameSource, "game_source"))
    # Для PGN — хеш нормализованного PGN.
    external_id: Mapped[str] = mapped_column(String(128))
    pgn: Mapped[str] = mapped_column(Text)
    white: Mapped[str] = mapped_column(String(100))
    black: Mapped[str] = mapped_column(String(100))
    white_elo: Mapped[int | None]
    black_elo: Mapped[int | None]
    result: Mapped[str] = mapped_column(String(8))
    time_control: Mapped[str | None] = mapped_column(String(32))
    played_at: Mapped[datetime | None]
    user_color: Mapped[Color | None] = mapped_column(str_enum(Color, "color"))
    opening_eco: Mapped[str | None] = mapped_column(String(8))
    opening_name: Mapped[str | None] = mapped_column(String(255))
    # Точность по версии площадки (Chess.com — у партий, разобранных там).
    source_white_accuracy: Mapped[float | None]
    source_black_accuracy: Mapped[float | None]
    # Часы по полуходам из `%clk` (сотые секунды, `app/review/clock.py`): остаток после хода и
    # потрачено на него; None — в PGN нет часов или контроль без базы (переписка).
    clocks: Mapped[list[int | None] | None] = mapped_column(ARRAY(sa.Integer))
    move_times: Mapped[list[int | None] | None] = mapped_column(ARRAY(sa.Integer))
    # Публичная ссылка на разбор (`/share/{token}`, бот); None — партия не опубликована.
    share_token: Mapped[str | None] = mapped_column(String(32), unique=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    user: Mapped[User] = relationship(back_populates="games")
    analyses: Mapped[list["Analysis"]] = relationship(back_populates="game", passive_deletes=True)


class Analysis(Base):
    __tablename__ = "analyses"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    game_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("games.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[AnalysisStatus] = mapped_column(
        str_enum(AnalysisStatus, "analysis_status"),
        default=AnalysisStatus.QUEUED,
        server_default=AnalysisStatus.QUEUED.value,
    )
    depth: Mapped[int]
    # Сколько линий считал движок (3 — режим «максимальная точность»).
    multipv: Mapped[int] = mapped_column(default=2, server_default="2")
    engine_version: Mapped[str | None] = mapped_column(String(64))
    runner: Mapped[AnalysisRunner] = mapped_column(
        str_enum(AnalysisRunner, "analysis_runner"),
        default=AnalysisRunner.SERVER,
        server_default=AnalysisRunner.SERVER.value,
    )
    # Точность по формуле Lichess (SPEC §4.3–4.4).
    white_accuracy: Mapped[float | None]
    black_accuracy: Mapped[float | None]
    # Точность «как у Chess.com» — приближение их формулы (`review/cc_accuracy.py`).
    cc_white_accuracy: Mapped[float | None]
    cc_black_accuracy: Mapped[float | None]
    phase_accuracy: Mapped[dict[str, Any] | None]
    error: Mapped[str | None] = mapped_column(Text)
    # Код ошибки для интерфейса (`app/api/errors.py`); `error` — подробности.
    error_code: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    started_at: Mapped[datetime | None]
    finished_at: Mapped[datetime | None]

    game: Mapped[Game] = relationship(back_populates="analyses")
    moves: Mapped[list["Move"]] = relationship(
        back_populates="analysis", passive_deletes=True, order_by="Move.ply"
    )


class Move(Base):
    __tablename__ = "moves"
    __table_args__ = (UniqueConstraint("analysis_id", "ply"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    analysis_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("analyses.id", ondelete="CASCADE"))
    ply: Mapped[int]
    san: Mapped[str] = mapped_column(String(16))
    uci: Mapped[str] = mapped_column(String(8))
    fen_before: Mapped[str] = mapped_column(String(100))
    # Оценки — с точки зрения игрока, делающего ход (SPEC §4.1).
    eval_before_cp: Mapped[int | None]
    eval_after_cp: Mapped[int | None]
    mate_before: Mapped[int | None]
    mate_after: Mapped[int | None]
    win_before: Mapped[float]
    win_after: Mapped[float]
    accuracy: Mapped[float]
    move_class: Mapped[MoveClass] = mapped_column("class", str_enum(MoveClass, "move_class"))
    is_miss: Mapped[bool] = mapped_column(default=False, server_default=sa.false())
    best_uci: Mapped[str | None] = mapped_column(String(8))
    best_san: Mapped[str | None] = mapped_column(String(16))
    # Формат JSON-полей — в app/workers/serialize.py.
    pv: Mapped[list[Any] | None]
    multipv: Mapped[list[Any] | None]
    # Лучшая линия соперника после хода (чем наказывается ошибка).
    reply_pv: Mapped[list[Any] | None]
    motifs: Mapped[dict[str, Any] | None]
    phase: Mapped[Phase] = mapped_column(str_enum(Phase, "phase"))

    analysis: Mapped[Analysis] = relationship(back_populates="moves")


class ImportJob(Base):
    """Импорт партий пользователя с Lichess / Chess.com (выполняет воркер)."""

    __tablename__ = "import_jobs"
    __table_args__ = (Index("ix_import_jobs_user_id_created_at", "user_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    source: Mapped[GameSource] = mapped_column(str_enum(GameSource, "game_source"))
    username: Mapped[str] = mapped_column(String(64))
    # Параметры: max_games — для Lichess, months — для Chess.com.
    max_games: Mapped[int | None]
    months: Mapped[int | None]
    status: Mapped[ImportStatus] = mapped_column(
        str_enum(ImportStatus, "import_status"),
        default=ImportStatus.QUEUED,
        server_default=ImportStatus.QUEUED.value,
    )
    # Получено от источника / сохранено новых / пропущено (варианты, партии без ходов,
    # ошибки PGN). Остальные полученные уже были в базе.
    fetched: Mapped[int] = mapped_column(default=0, server_default="0")
    imported: Mapped[int] = mapped_column(default=0, server_default="0")
    skipped: Mapped[int] = mapped_column(default=0, server_default="0")
    error: Mapped[str | None] = mapped_column(Text)
    # Код ошибки для интерфейса (`app/api/errors.py`); `error` — подробности.
    error_code: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    started_at: Mapped[datetime | None]
    finished_at: Mapped[datetime | None]


class Explanation(Base):
    __tablename__ = "explanations"
    __table_args__ = (UniqueConstraint("facts_hash", "lang"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    facts_hash: Mapped[str] = mapped_column(String(64))
    lang: Mapped[str] = mapped_column(String(8))
    text: Mapped[str] = mapped_column(Text)
    # "template" для шаблонных объяснений без LLM.
    provider: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class PositionEval(Base):
    """Кэш анализа позиций; fen_key — FEN без счётчиков ходов."""

    __tablename__ = "position_evals"

    fen_key: Mapped[str] = mapped_column(String(100), primary_key=True)
    depth: Mapped[int] = mapped_column(primary_key=True)
    multipv: Mapped[int] = mapped_column(primary_key=True)
    data: Mapped[dict[str, Any]]


class Puzzle(Base):
    """Пазл из ошибки пользователя (`app/puzzles/`): позиция до ошибки и решение — лучшая
    линия до выигрыша материала или мата. Повторение — по коробкам Лейтнера (`srs.py`)."""

    __tablename__ = "puzzles"
    __table_args__ = (
        Index("ix_puzzles_user_id_next_review_at", "user_id", "next_review_at"),
        # Одна позиция — один пазл: повторный анализ партии не плодит дубли.
        UniqueConstraint("user_id", "fen"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    # SET NULL: пазл переживает удаление анализа; при повторном анализе ссылка обновляется.
    move_id: Mapped[int | None] = mapped_column(ForeignKey("moves.id", ondelete="SET NULL"))
    fen: Mapped[str] = mapped_column(String(100))
    # Ходы игрока и ответы соперника по очереди, первый и последний — ходы игрока.
    solution_uci: Mapped[list[str]] = mapped_column(ARRAY(String(8)))
    themes: Mapped[list[str]] = mapped_column(ARRAY(String(32)), server_default="{}")
    attempts: Mapped[int] = mapped_column(default=0, server_default="0")
    # Результат последней попытки.
    solved: Mapped[bool] = mapped_column(default=False, server_default=sa.false())
    # Коробка Лейтнера: 0 — новый или после ошибки, 1…5 — интервалы повторения.
    box: Mapped[int] = mapped_column(sa.SmallInteger, default=0, server_default="0")
    # None — новый пазл (ещё не решался).
    next_review_at: Mapped[datetime | None]
    last_attempt_at: Mapped[datetime | None]
    # Пазл из библиотеки Lichess (копия при первом показе пользователю); None — из своей
    # партии. Такой пазл попадает в повторение только после неудачной попытки.
    library_id: Mapped[str | None] = mapped_column(
        ForeignKey("library_puzzles.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class LibraryPuzzle(Base):
    """Пазл из открытой базы Lichess (CC0, `python -m app.puzzles.library import`): общий для
    всех пользователей. `fen` — позиция до хода соперника `moves_uci[0]`, дальше — решение
    (первый и последний ходы — ходы игрока). Темы — в словаре мотивов приложения."""

    __tablename__ = "library_puzzles"
    __table_args__ = (
        Index("ix_library_puzzles_rating", "rating"),
        Index("ix_library_puzzles_themes", "themes", postgresql_using="gin"),
    )

    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    fen: Mapped[str] = mapped_column(String(100))
    moves_uci: Mapped[list[str]] = mapped_column(ARRAY(String(8)))
    rating: Mapped[int]
    rating_dev: Mapped[int] = mapped_column(sa.SmallInteger)
    popularity: Mapped[int] = mapped_column(sa.SmallInteger)
    plays: Mapped[int]
    themes: Mapped[list[str]] = mapped_column(ARRAY(String(32)))
    phase: Mapped[Phase | None] = mapped_column(str_enum(Phase, "phase"))
    # Семейство дебюта из меток Lichess («Sicilian Defense»), если пазл из дебюта.
    opening: Mapped[str | None] = mapped_column(String(64))


class PuzzleAttempt(Base):
    """Завершённая попытка решить пазл (решён или нет) — для серии и истории."""

    __tablename__ = "puzzle_attempts"
    __table_args__ = (Index("ix_puzzle_attempts_user_id_created_at", "user_id", "created_at"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    puzzle_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("puzzles.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    correct: Mapped[bool]
    hint_used: Mapped[bool] = mapped_column(default=False, server_default=sa.false())
    # Сессия 16: `srs` — повторение (меняет коробку), `practice` — тема, `rush` — на время;
    # practice и rush коробку и дату повторения не меняют.
    mode: Mapped[str] = mapped_column(String(16), default="srs", server_default="srs")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class TelegramChat(Base):
    """Чат Telegram-бота: язык ответов (из `language_code`, меняется `/lang`)."""

    __tablename__ = "telegram_chats"

    chat_id: Mapped[int] = mapped_column(sa.BigInteger, primary_key=True, autoincrement=False)
    lang: Mapped[str] = mapped_column(String(8), default="ru", server_default="ru")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    last_request_at: Mapped[datetime | None]


# --- Сессия 13: дебюты (SPEC «Сессия 13») ---


class ExplorerCacheEntry(Base):
    """Ответ Lichess Opening Explorer по позиции (`app/explorer/`). `source` — `masters` или
    `lichess`; `params` — нормализованные параметры запроса (рейтинги, контроль) или ''."""

    __tablename__ = "explorer_cache"

    source: Mapped[str] = mapped_column(String(16), primary_key=True)
    epd: Mapped[str] = mapped_column(String(100), primary_key=True)
    params: Mapped[str] = mapped_column(String(64), primary_key=True, server_default="")
    data: Mapped[dict[str, Any]]
    fetched_at: Mapped[datetime] = mapped_column(server_default=func.now())


class MasterGame(Base):
    """Партия из базы мастеров Lichess (`/masters/pgn/{id}`) — образцовая партия курса."""

    __tablename__ = "master_games"

    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    pgn: Mapped[str] = mapped_column(Text)
    white: Mapped[str] = mapped_column(String(100))
    black: Mapped[str] = mapped_column(String(100))
    white_rating: Mapped[int | None]
    black_rating: Mapped[int | None]
    year: Mapped[int | None] = mapped_column(sa.SmallInteger)
    result: Mapped[str] = mapped_column(String(8))
    fetched_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Course(Base):
    """Курс по дебютной линии за выбранный цвет (`app/courses/`): дерево ходов дальше теории
    по партиям мастеров, проверенное движком, с планами по структуре и образцовыми партиями.
    Содержание общее для всех пользователей и после готовности не меняется: `key` — хеш
    цвета, линии и `builder_version`, новая версия сборщика даёт новый курс."""

    __tablename__ = "courses"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    key: Mapped[str] = mapped_column(String(64), unique=True)
    color: Mapped[Color] = mapped_column(str_enum(Color, "color"))
    name: Mapped[str] = mapped_column(String(255))
    eco: Mapped[str | None] = mapped_column(String(8))
    # Исходная линия от начальной позиции (из каталога или репертуара пользователя).
    line_uci: Mapped[list[str]] = mapped_column(ARRAY(String(8)))
    status: Mapped[CourseStatus] = mapped_column(
        str_enum(CourseStatus, "course_status"), default=CourseStatus.QUEUED
    )
    # 0…100 — для индикатора сборки.
    progress: Mapped[int] = mapped_column(sa.SmallInteger, default=0, server_default="0")
    error_code: Mapped[str | None] = mapped_column(String(32))
    # `app.courses.types.CourseTree` (JSON), есть при status = ready.
    tree: Mapped[dict[str, Any] | None]
    builder_version: Mapped[int] = mapped_column(sa.SmallInteger)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    built_at: Mapped[datetime | None]


class UserCourse(Base):
    """Курс в списке пользователя («Мои курсы»): откуда добавлен и когда изучался."""

    __tablename__ = "user_courses"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    course_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("courses.id", ondelete="CASCADE"), primary_key=True
    )
    # "catalog" — выбран в каталоге дебютов, "repertoire" — из своего репертуара.
    source: Mapped[str] = mapped_column(String(16))
    added_at: Mapped[datetime] = mapped_column(server_default=func.now())
    last_studied_at: Mapped[datetime | None]


class TrainerCard(Base):
    """Карточка тренажёра: позиция курса, где ход за учеником (`node_id` — узел дерева
    курса перед его ходом). Повторение — коробки Лейтнера, как у пазлов (`puzzles/srs.py`)."""

    __tablename__ = "trainer_cards"
    __table_args__ = (
        UniqueConstraint("user_id", "course_id", "node_id"),
        Index("ix_trainer_cards_user_id_next_review_at", "user_id", "next_review_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    course_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("courses.id", ondelete="CASCADE"))
    node_id: Mapped[int]
    epd: Mapped[str] = mapped_column(String(100))
    box: Mapped[int] = mapped_column(sa.SmallInteger, default=0, server_default="0")
    attempts: Mapped[int] = mapped_column(default=0, server_default="0")
    # Результат последней попытки; None — карточка ещё не проверялась.
    last_correct: Mapped[bool | None]
    next_review_at: Mapped[datetime | None]
    last_attempt_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class TrainerAttempt(Base):
    """Ответ в тренажёре: `verdict` — main (ход курса), alternative (не из курса, но движок
    считает его не хуже порога), wrong."""

    __tablename__ = "trainer_attempts"
    __table_args__ = (Index("ix_trainer_attempts_user_id_created_at", "user_id", "created_at"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    card_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("trainer_cards.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    uci: Mapped[str] = mapped_column(String(8))
    verdict: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


# --- Сессия 16: тренировка — слабые места, пазлы по темам и на время, эндшпиль ---


class PuzzleRushRun(Base):
    """Завершённый забег «Пазлы на время» (16.2): решено, ошибок, длительность, фильтры."""

    __tablename__ = "puzzle_rush_runs"
    __table_args__ = (Index("ix_puzzle_rush_runs_user_id_created_at", "user_id", "created_at"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    score: Mapped[int]
    mistakes: Mapped[int]
    duration_s: Mapped[int]
    # {"theme": …, "phase": …, "eco": …} — только заданные.
    filters: Mapped[dict[str, Any]] = mapped_column(server_default="{}")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class EndgameAttempt(Base):
    """Попытка в тренажёре эндшпиля (16.3). `source` — `catalog` (типовая позиция, `key` — её
    id) или `game` (позиция из своей партии, `key` — id хода); `goal` — `win` или `draw`."""

    __tablename__ = "endgame_attempts"
    __table_args__ = (Index("ix_endgame_attempts_user_id_key", "user_id", "source", "key"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    source: Mapped[str] = mapped_column(String(16))
    key: Mapped[str] = mapped_column(String(64))
    goal: Mapped[str] = mapped_column(String(8))
    success: Mapped[bool]
    # Полуходов сыграно с начальной позиции.
    plies: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class MiddlegameAttempt(Base):
    """Попытка в тренажёре миттельшпиля. `source` — `master` («Ход мастера», `key` — ключ партии
    книги, `score` / `max_score` — очки за угаданные ходы) или `game` (доигрывание своей
    ошибки, `key` — id хода, `goal` — `win` или `hold`)."""

    __tablename__ = "middlegame_attempts"
    __table_args__ = (Index("ix_middlegame_attempts_user_id_key", "user_id", "source", "key"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    source: Mapped[str] = mapped_column(String(16))
    key: Mapped[str] = mapped_column(String(64))
    goal: Mapped[str | None] = mapped_column(String(8))
    success: Mapped[bool]
    score: Mapped[int | None]
    max_score: Mapped[int | None]
    # Полуходов сыграно с начальной позиции.
    plies: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class TablebaseCacheEntry(Base):
    """Ответ таблиц Syzygy (Lichess tablebase) по позиции ≤ 7 фигур (16.3); `epd` — FEN без
    счётчиков ходов. Ответ таблиц не устаревает."""

    __tablename__ = "tablebase_cache"

    epd: Mapped[str] = mapped_column(String(100), primary_key=True)
    data: Mapped[dict[str, Any]]
    fetched_at: Mapped[datetime] = mapped_column(server_default=func.now())


class CoachGoal(Base):
    """Цель тренера (сессия 17): с какого рейтинга на какой, на какой площадке и в каком
    контроле, сколько времени в день. Активная цель у пользователя одна (`archived_at` пуст);
    новая цель архивирует прежнюю, история целей сохраняется."""

    __tablename__ = "coach_goals"
    __table_args__ = (
        Index(
            "uq_coach_goals_user_id_active",
            "user_id",
            unique=True,
            postgresql_where=sa.text("archived_at IS NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    source: Mapped[GameSource] = mapped_column(str_enum(GameSource, "game_source"))
    # `TimeClass` из `app/review/game_rating.py`: bullet | blitz | rapid | daily.
    time_class: Mapped[str] = mapped_column(String(8))
    # Рейтинг на площадке в этом контроле на момент постановки цели (по последней партии).
    start_rating: Mapped[int]
    target_rating: Mapped[int]
    minutes_per_day: Mapped[int]
    days_per_week: Mapped[int]
    # IANA-зона браузера: границы «дня» для плана и зачёта заданий.
    tz: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    achieved_at: Mapped[datetime | None]
    archived_at: Mapped[datetime | None]


class CoachPlan(Base):
    """План тренера на неделю (с понедельника по зоне цели): снимок диагностики, распределение
    времени по видам занятий и прогноз на момент сборки. Пересобирается лениво — при первом
    обращении в новой неделе — или по запросу пользователя."""

    __tablename__ = "coach_plans"
    __table_args__ = (UniqueConstraint("goal_id", "week_start"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    goal_id: Mapped[int] = mapped_column(ForeignKey("coach_goals.id", ondelete="CASCADE"))
    week_start: Mapped[date]
    diagnosis: Mapped[dict[str, Any]]
    allocation: Mapped[list[Any]]
    forecast: Mapped[dict[str, Any] | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class CoachTask(Base):
    """Задание дня (домашка): вид, параметры ссылки на тренировку, норма и прогресс. Прогресс
    считается по уже существующим таблицам (попытки пазлов, эндшпиля, тренажёра, партии);
    `done_at` — когда норма выполнена или пользователь отметил задание вручную."""

    __tablename__ = "coach_tasks"
    __table_args__ = (Index("ix_coach_tasks_user_id_day", "user_id", "day"),)

    id: Mapped[int] = mapped_column(sa.BigInteger, sa.Identity(), primary_key=True)
    plan_id: Mapped[int] = mapped_column(ForeignKey("coach_plans.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    day: Mapped[date]
    position: Mapped[int]
    # puzzles | rush | endgames | course | play | review | lesson (SPEC «Сессия 17»).
    kind: Mapped[str] = mapped_column(String(16))
    params: Mapped[dict[str, Any]] = mapped_column(server_default="{}")
    target: Mapped[int]
    progress: Mapped[int] = mapped_column(server_default="0")
    minutes: Mapped[int]
    done_at: Mapped[datetime | None]


class CoachLessonRead(Base):
    """Прочитанный урок тренера (17.2): `POST /coach/lessons/{key}/read`; заодно засчитывает
    задание дня с этим уроком."""

    __tablename__ = "coach_lesson_reads"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    read_at: Mapped[datetime] = mapped_column(server_default=func.now())
