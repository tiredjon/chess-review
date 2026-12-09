"""Конфигурация приложения: все значения берутся из env / .env."""

import secrets
from enum import StrEnum
from functools import lru_cache
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BeforeValidator, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict
from sqlalchemy.engine import make_url

from app.core.rates import Rate

AnalysisMode = Literal["fast", "balanced", "max"]


class LLMProviderName(StrEnum):
    NONE = "none"
    GEMINI = "gemini"
    OPENAI = "openai"
    ANTHROPIC = "anthropic"


def _rate(value: object) -> object:
    return Rate.parse(value) if isinstance(value, str) else value


# NoDecode: в env — строка «30/hour», а не JSON (Rate — составной тип для pydantic-settings).
RateSetting = Annotated[Rate, NoDecode, BeforeValidator(_rate)]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: Literal["dev", "test", "prod"] = "dev"
    log_level: str = "INFO"
    log_format: Literal["console", "json"] = "console"
    cors_origins: list[str] = ["http://localhost:3000"]

    database_url: str = "postgresql+asyncpg://chess:chess@localhost:5432/chess_review"
    redis_url: str = "redis://localhost:6379/0"

    # Dev-пользователь из начальной миграции: до сессии 10 все запросы шли от него.
    # Первый зарегистрированный получает эту запись вместе с данными (AUTH_CLAIM_DEV_USER).
    default_user_id: UUID = UUID("00000000-0000-0000-0000-000000000001")
    default_user_email: str = "dev@localhost"

    # Auth (`app/auth/`). Без JWT_SECRET в dev/test ключ случайный на процесс: после
    # перезапуска API access-токены недействительны, сессии продлеваются refresh-токеном.
    jwt_secret: SecretStr | None = None
    access_token_ttl_s: int = Field(default=15 * 60, ge=30)
    refresh_token_ttl_days: int = Field(default=30, ge=1)
    # Повтор только что заменённого refresh-токена (две вкладки обновились разом)
    # в этом окне — 401 без отзыва сессии; позже — признак кражи, отзывается вся цепочка.
    refresh_reuse_grace_s: int = Field(default=10, ge=0)
    # Токен для EventSource (SSE не умеет заголовки): короткий и только на один анализ.
    stream_token_ttl_s: int = Field(default=60, ge=5)
    cookie_secure: bool = False
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    auth_claim_dev_user: bool = True

    # Лимиты «N/период» (период: s, m, h, d или second / minute / hour / day, можно
    # с числом: 10/30s). Импорт, анализ и LLM — на пользователя, вход и регистрация — на IP.
    rate_limit_enabled: bool = True
    rate_limit_import: RateSetting = Rate(30, 3600)
    rate_limit_analyze: RateSetting = Rate(100, 3600)
    rate_limit_llm: RateSetting = Rate(300, 3600)
    rate_limit_login: RateSetting = Rate(10, 60)
    rate_limit_register: RateSetting = Rate(10, 3600)
    # Сессия 11: сохранение анализа из браузера (сервер только разбирает готовые оценки),
    # оценка позиции в режиме исследования движком API, запросы к Telegram-боту (на чат).
    rate_limit_browser: RateSetting = Rate(300, 3600)
    rate_limit_explore: RateSetting = Rate(600, 3600)
    rate_limit_bot: RateSetting = Rate(20, 3600)
    # IP клиента из X-Forwarded-For (только за своим reverse proxy).
    trust_forwarded_for: bool = False

    stockfish_path: str = "stockfish"
    engine_pool_size: int = Field(default=4, ge=1)
    engine_threads: int = Field(default=1, ge=1)
    engine_hash_mb: int = Field(default=128, ge=16)
    # Таймаут анализа одной позиции; после него процесс перезапускается.
    engine_timeout_s: float = Field(default=60.0, gt=0)
    analysis_depth: int = Field(default=18, ge=1, le=40)
    # Разбору нужны две линии: вторая — для `great` (насколько лучший ход единственный).
    # Третья нигде не используется, а поиск альтернатив с ней почти вдвое дороже.
    analysis_multipv: int = Field(default=2, ge=1, le=5)
    # Режимы анализа, которые выбирает пользователь: «быстрый» и «максимальная точность»
    # (средний — `analysis_depth` / `analysis_multipv`). Три линии нужны, чтобы жертвы
    # и единственные ходы оценивались надёжнее, но поиск альтернатив стоит заметно дороже.
    analysis_depth_fast: int = Field(default=12, ge=1, le=40)
    analysis_depth_max: int = Field(default=24, ge=1, le=40)
    analysis_multipv_max: int = Field(default=3, ge=1, le=5)
    # Партий одновременно в одном воркере (они делят пул движков).
    worker_max_jobs: int = Field(default=2, ge=1)
    # Анализ дольше этого считается зависшим и помечается failed.
    analysis_job_timeout_s: int = Field(default=1800, ge=60)
    # Остановка воркера (деплой): новые задачи не берутся, идущие доделываются до этого
    # срока, потом прерываются и повторяются после запуска. 0 — прерывать сразу (dev).
    worker_shutdown_wait_s: int = Field(default=0, ge=0)
    # Режим исследования позиции через API: свой небольшой пул движка в процессе API
    # (запускается при первом запросе), чтобы не ждать в очереди за анализами партий.
    explore_depth: int = Field(default=18, ge=1, le=40)
    explore_pool_size: int = Field(default=1, ge=1)
    # Глубина, на которой браузерный анализ сохраняется (меньше — слишком грубый разбор).
    browser_min_depth: int = Field(default=10, ge=1, le=40)

    # Telegram-бот (`app/bot/`, сервис `bot` в compose). Без токена бот не запускается.
    telegram_bot_token: SecretStr | None = None
    telegram_api_url: str = "https://api.telegram.org"
    # Системный пользователь, которому принадлежат партии из бота (сид в миграции).
    bot_user_id: UUID = UUID("00000000-0000-0000-0000-000000000002")
    # Адрес веб-приложения для ссылок на разбор (`/share/{token}`).
    public_web_url: str = "http://localhost:3000"
    # Разборов одновременно и сколько ждать анализа партии.
    bot_max_concurrency: int = Field(default=4, ge=1)
    bot_analysis_timeout_s: int = Field(default=600, ge=30)

    # Импорт партий. Lichess отвечает 404 на дефолтные User-Agent библиотек
    # (curl/…, python-httpx/…) — нужен собственный.
    import_user_agent: str = "ChessReview/0.1 (self-hosted game review)"
    lichess_api_url: str = "https://lichess.org"
    # Необязателен: с токеном Lichess отдаёт партии быстрее (30 в секунду вместо 20).
    lichess_token: SecretStr | None = None
    chesscom_api_url: str = "https://api.chess.com"
    import_http_timeout_s: float = Field(default=30.0, gt=0)
    # Попыток на запрос при 429 / 5xx / сетевой ошибке.
    import_max_attempts: int = Field(default=3, ge=1)
    # Пауза после 429 без Retry-After: Lichess просит ждать минуту.
    import_rate_limit_wait_s: float = Field(default=60.0, ge=0)
    import_job_timeout_s: int = Field(default=1800, ge=60)
    # Автоимпорт с Chess.com (`app/workers/sync.py`): раз в столько минут воркер забирает
    # новые партии пользователей с включённым автоимпортом и ставит на разбор не больше
    # `chesscom_sync_max_analyses` за проход (после долгого перерыва — не всё сразу).
    chesscom_sync_interval_min: int = Field(default=10, ge=1, le=60)
    chesscom_sync_max_analyses: int = Field(default=10, ge=0)
    # При включении разбираются и партии за столько часов до него: сыгранные перед
    # включением (и начатые до него — время партии считается по её началу).
    chesscom_sync_lookback_h: int = Field(default=24, ge=0, le=24 * 31)

    # Сессия 13 — дебюты. Lichess Opening Explorer (`app/explorer/`): база мастеров и база
    # Lichess, без токена. Lichess просит не больше одного запроса одновременно — между
    # запросами пауза; ответы кэшируются в `explorer_cache`.
    explorer_api_url: str = "https://explorer.lichess.ovh"
    explorer_min_interval_s: float = Field(default=1.0, ge=0)
    explorer_cache_days: int = Field(default=30, ge=1)
    # Курс по линии (`app/courses/`): строится воркером до `course_target_plies` полуходов
    # (30 — до 15-го хода), не больше `course_max_nodes` узлов; у соперника — до
    # `course_opponent_branches` ответов с долей у мастеров не меньше `course_min_share`.
    course_target_plies: int = Field(default=30, ge=10, le=60)
    course_max_nodes: int = Field(default=80, ge=10, le=400)
    course_opponent_branches: int = Field(default=3, ge=1, le=5)
    course_min_share: float = Field(default=0.1, gt=0, lt=1)
    course_engine_depth: int = Field(default=16, ge=8, le=30)
    course_job_timeout_s: int = Field(default=1800, ge=60)
    # Ход не из курса засчитывается в тренажёре, если теряет не больше стольких пунктов
    # win% против лучшего (и этим же порогом движок проверяет ходы мастеров при сборке курса).
    course_alt_threshold: float = Field(default=5.0, gt=0, le=20)
    rate_limit_course: RateSetting = Rate(20, 3600)
    rate_limit_trainer: RateSetting = Rate(600, 3600)

    # Сессия 16.3 — тренажёр эндшпиля. Таблицы Syzygy (≤ 7 фигур) — Lichess tablebase без
    # токена; вежливость как у Explorer: один запрос за раз, пауза, 429 → ждать. Ответы
    # не устаревают и кэшируются в `tablebase_cache`. Лимит — на пользователя: в партии
    # тренажёра запрос идёт после каждого хода человека (ответ бота — из того же ответа).
    tablebase_api_url: str = "https://tablebase.lichess.ovh"
    tablebase_min_interval_s: float = Field(default=0.3, ge=0)
    rate_limit_tablebase: RateSetting = Rate(1200, 3600)
    # Сколько позиций из своих партий отдаёт `GET /endgames/mine` (по умолчанию и максимум).
    endgames_mine_limit: int = Field(default=30, ge=1, le=200)
    # Сколько позиций из своих партий отдаёт `GET /middlegames/mine` (по умолчанию и максимум).
    middlegames_mine_limit: int = Field(default=30, ge=1, le=200)

    llm_provider: LLMProviderName = LLMProviderName.NONE
    llm_model: str | None = None
    gemini_api_key: SecretStr | None = None
    openai_api_key: SecretStr | None = None
    anthropic_api_key: SecretStr | None = None
    llm_timeout_s: float = Field(default=30.0, gt=0)
    # Одновременных запросов к LLM при пакетном объяснении ходов разбора.
    llm_max_concurrency: int = Field(default=4, ge=1)

    @model_validator(mode="after")
    def _jwt_secret(self) -> "Settings":
        if self.jwt_secret is None or not self.jwt_secret.get_secret_value():
            if self.app_env == "prod":
                raise ValueError("JWT_SECRET обязателен при APP_ENV=prod")
            self.jwt_secret = SecretStr(secrets.token_urlsafe(32))
        return self

    @model_validator(mode="after")
    def _prod_safety(self) -> "Settings":
        """В prod API не стартует со значениями, безопасными только на localhost."""
        if self.app_env != "prod":
            return self
        problems = []
        if len(self.jwt_key) < 32:
            problems.append("JWT_SECRET короче 32 символов (openssl rand -base64 32)")
        if not self.cookie_secure:
            problems.append("COOKIE_SECURE=false: refresh-cookie уйдёт по HTTP")
        if not self.cors_origins or any(
            not o.startswith("https://") or "localhost" in o for o in self.cors_origins
        ):
            problems.append("CORS_ORIGINS — только https-origin прод-домена")
        if not self.public_web_url.startswith("https://") or "localhost" in self.public_web_url:
            problems.append("PUBLIC_WEB_URL — https-адрес прод-домена")
        if self.auth_claim_dev_user:
            problems.append("AUTH_CLAIM_DEV_USER=true: данные dev-пользователя получит первый")
        if not self.rate_limit_enabled:
            problems.append("RATE_LIMIT_ENABLED=false")
        if make_url(self.database_url).password in (None, "", "chess"):
            problems.append("пароль PostgreSQL по умолчанию (POSTGRES_PASSWORD)")
        if problems:
            raise ValueError("Небезопасная конфигурация для APP_ENV=prod: " + "; ".join(problems))
        return self

    def analysis_preset(self, mode: AnalysisMode) -> tuple[int, int]:
        """(глубина, MultiPV) режима анализа."""
        if mode == "fast":
            return self.analysis_depth_fast, min(2, self.analysis_multipv)
        if mode == "max":
            return self.analysis_depth_max, self.analysis_multipv_max
        return self.analysis_depth, self.analysis_multipv

    @property
    def jwt_key(self) -> str:
        assert self.jwt_secret is not None
        return self.jwt_secret.get_secret_value()


@lru_cache
def get_settings() -> Settings:
    return Settings()
