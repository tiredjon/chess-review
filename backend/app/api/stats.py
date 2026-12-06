"""Статистика пользователя по партиям."""

from fastapi import APIRouter

from app.api.deps import CurrentUser, SessionDep
from app.api.schemas import PeerStatsOut, StatsOut
from app.db.models import GameSource
from app.review.game_rating import TimeClass
from app.stats.peers import peer_stats
from app.stats.queries import user_stats

router = APIRouter(tags=["stats"])


@router.get("/stats/me")
async def my_stats(
    session: SessionDep,
    user: CurrentUser,
    source: GameSource | None = None,
    time_class: TimeClass | None = None,
) -> StatsOut:
    """Агрегаты по партиям пользователя: точность во времени, дебюты, фазы, классы ходов,
    частые мотивы ошибок. Фильтры — по источнику и контролю времени."""
    return await user_stats(session, user.id, source=source, time_class=time_class)


@router.get("/stats/peers")
async def my_peer_stats(
    session: SessionDep,
    user: CurrentUser,
    source: GameSource | None = None,
    time_class: TimeClass | None = None,
) -> PeerStatsOut:
    """Таблицы «я против игроков моего рейтинга»: дебют, тактика (найдено / допущено),
    эндшпиль. Без фильтра контроля — самый частый контроль разобранных партий."""
    return await peer_stats(session, user.id, source=source, time_class=time_class)
