"""Настройки ARQ-воркера: `arq app.workers.settings.WorkerSettings`."""

from typing import Any, ClassVar

import structlog
from arq import cron, func
from arq.connections import RedisSettings

from app.core.config import get_settings
from app.core.logging import configure_logging
from app.db.session import Database
from app.engine.pool import EnginePool
from app.importers.http import make_http_client
from app.workers import courses, imports, sync
from app.workers.analysis import TASK_NAME, analyze_game

log = structlog.get_logger(__name__)

settings = get_settings()


async def startup(ctx: dict[str, Any]) -> None:
    configure_logging(settings)
    # Без движка воркер бесполезен — пул запускается сразу и падает громко.
    pool = EnginePool.from_settings(settings)
    await pool.start()
    ctx["settings"] = settings
    ctx["engine"] = pool
    ctx["engine_version"] = pool.version
    ctx["db"] = Database(settings.database_url)
    ctx["http"] = make_http_client(settings)
    log.info("worker.startup", engine=pool.version, pool=pool.size)


async def shutdown(ctx: dict[str, Any]) -> None:
    await ctx["engine"].close()
    await ctx["db"].dispose()
    await ctx["http"].aclose()
    log.info("worker.shutdown")


class WorkerSettings:
    functions: ClassVar[list[Any]] = [
        func(analyze_game, name=TASK_NAME, timeout=settings.analysis_job_timeout_s, max_tries=3),
        func(
            imports.import_games,
            name=imports.TASK_NAME,
            timeout=settings.import_job_timeout_s,
            max_tries=3,
        ),
        # Внутри задачи — свой таймаут `course_job_timeout_s` с кодом ошибки; этот — запасной.
        func(
            courses.build_course,
            name=courses.TASK_NAME,
            timeout=settings.course_job_timeout_s + 60,
            max_tries=3,
        ),
        func(
            sync.sync_chesscom_user,
            name=sync.TASK_NAME,
            timeout=settings.import_job_timeout_s,
            max_tries=3,
        ),
    ]
    cron_jobs: ClassVar[list[Any]] = [
        cron(
            sync.sync_chesscom,
            name=sync.CRON_NAME,
            minute=set(range(0, 60, settings.chesscom_sync_interval_min)),
            # После простоя воркера новые партии подтягиваются сразу, а не по расписанию.
            run_at_startup=True,
            timeout=settings.import_job_timeout_s,
        ),
    ]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = RedisSettings.from_dsn(settings.redis_url)
    max_jobs = settings.worker_max_jobs
    job_completion_wait = settings.worker_shutdown_wait_s
    # Ключ состояния для `arq … --check` (healthcheck контейнера); по умолчанию — раз в час.
    health_check_interval = 60
