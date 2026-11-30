from fastapi import APIRouter

from app.api import (
    analyses,
    auth,
    browser,
    coach,
    coach_diagnosis,
    courses,
    endgames,
    engine,
    explain,
    explorer,
    games,
    imports,
    insights,
    middlegames,
    plans,
    puzzles,
    repertoire,
    shared,
    stats,
    trainer,
)

# Роуты §8.
api_router = APIRouter(prefix="/api/v1")
api_router.include_router(auth.router)
api_router.include_router(games.router)
api_router.include_router(analyses.router)
api_router.include_router(imports.router)
api_router.include_router(explain.router)
api_router.include_router(stats.router)
api_router.include_router(puzzles.router)
# Сессия 11: публичные ссылки на разбор (без входа) и управление ими.
api_router.include_router(shared.router)
api_router.include_router(browser.router)
api_router.include_router(engine.router)
# Сессия 13: дебюты — репертуар, курсы по линиям, тренажёр, explorer и идеи позиции.
api_router.include_router(repertoire.router)
api_router.include_router(courses.router)
api_router.include_router(trainer.router)
api_router.include_router(explorer.router)
api_router.include_router(plans.router)
# Сессия 16: тренировка — слабые места, тренажёр эндшпиля (пазлы по темам — в puzzles).
api_router.include_router(insights.router)
api_router.include_router(endgames.router)
api_router.include_router(middlegames.router)
# Сессия 17: тренер — цель, диагностика против эталонов, план, домашка, прогноз, уроки.
api_router.include_router(coach_diagnosis.router)
api_router.include_router(coach.router)
