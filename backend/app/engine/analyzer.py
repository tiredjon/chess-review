"""Анализ позиций партии: финальные — без движка, остальные — через кэш и пул.

Бюджет времени (SPEC §10) не позволяет MultiPV=3 везде: он примерно втрое дороже
MultiPV=1. Альтернативные линии нужны только для `great` — когда сыгран лучший ход.
Поэтому каждая позиция анализируется с MultiPV=1, а если в партии из неё сыгран
лучший ход, отдельным поиском без этого хода добираются ещё `multipv − 1` линий.
Итог эквивалентен MultiPV=`multipv`, но стоит ~1× на каждую доп. линию и только там,
где она нужна. Очевидному ходу (взятие в ответ, выгодное взятие — `is_obvious`)
`great` не ставится никогда, поэтому для него альтернативы не ищутся вовсе.

Партия делится на сплошные куски подряд идущих позиций; кусок целиком считает один
процесс движка (`EnginePool.session`), а куски идут параллельно. Альтернативы
считаются тем же процессом сразу после основного поиска, а повторный анализ партии
даёт те же оценки.
"""

import asyncio
import contextlib
import math
from collections.abc import Callable, Collection, Sequence
from contextlib import AbstractAsyncContextManager
from typing import Protocol

import chess

from app.engine.cache import EvalCache, fen_key
from app.review.classify import is_obvious
from app.review.evaluate import terminal_eval
from app.review.types import PositionEval


class PositionEngine(Protocol):
    async def analyse(
        self,
        board: chess.Board,
        *,
        depth: int,
        multipv: int,
        exclude: Collection[chess.Move] = (),
    ) -> PositionEval: ...


ProgressCallback = Callable[[int, int], None]

# Кусков на процесс пула: больше одного, чтобы процесс, раньше закончивший лёгкий кусок
# (дебют, часто из кэша), взял следующий, а не простаивал, пока другие досчитывают.
CHUNKS_PER_ENGINE = 2
# Параллельность, если движок не говорит свою (`size` у `EnginePool`).
DEFAULT_PARALLELISM = 4


class Analyzer:
    def __init__(self, engine: PositionEngine, cache: EvalCache | None = None) -> None:
        self.engine = engine
        self.cache = cache

    async def analyse(
        self,
        board: chess.Board,
        *,
        depth: int,
        multipv: int,
        played: Collection[chess.Move] = (),
    ) -> PositionEval:
        """Оценка позиции; `played` — ходы, сыгранные из неё в партии.

        Полный набор из `multipv` линий считается, только если среди `played`
        есть лучший ход движка; иначе возвращается одна линия.
        """
        return await self._analyse(self.engine, board, depth=depth, multipv=multipv, played=played)

    async def _analyse(
        self,
        engine: PositionEngine,
        board: chess.Board,
        *,
        depth: int,
        multipv: int,
        played: Collection[chess.Move] = (),
    ) -> PositionEval:
        terminal = terminal_eval(board)
        if terminal is not None:
            return terminal
        key = fen_key(board)
        if multipv > 1:
            full = await self._cached(key, depth, multipv)
            if full is not None:
                return full

        base = await self._cached(key, depth, 1)
        if base is None:
            base = await engine.analyse(board, depth=depth, multipv=1)
            await self._store(key, depth, 1, base)

        best = base.best_move
        if multipv <= 1 or best is None or best not in played or board.legal_moves.count() < 2:
            return base

        # Тем же процессом: позиция только что посчитана и лежит в его хэше.
        alternatives = await engine.analyse(
            board, depth=depth, multipv=multipv - 1, exclude=(best,)
        )
        full = PositionEval(
            score=base.score, lines=base.lines[:1] + alternatives.lines, depth=base.depth
        )
        await self._store(key, depth, multipv, full)
        return full

    async def analyse_game(
        self,
        positions: Sequence[chess.Board],
        moves: Sequence[chess.Move],
        *,
        depth: int,
        multipv: int,
        on_progress: ProgressCallback | None = None,
    ) -> list[PositionEval]:
        """Оценки всех позиций партии (`positions` — на одну больше, чем `moves`).

        Куски подряд идущих позиций считаются параллельно, каждый — одним процессом
        движка; повторы по ключу кэша — один раз. `on_progress(done, total)` — после
        каждой позиции.
        """
        if len(positions) != len(moves) + 1:
            raise ValueError("позиций должно быть на одну больше, чем ходов")

        results: list[PositionEval | None] = [terminal_eval(board) for board in positions]
        # Уникальные позиции — в порядке первого появления в партии.
        unique: dict[str, tuple[chess.Board, set[chess.Move]]] = {}
        for index, board in enumerate(positions):
            if results[index] is not None:
                continue
            _, played = unique.setdefault(fen_key(board), (board, set()))
            # Очевидный ход не бывает `great`: альтернативы к нему не нужны. Проверка —
            # как в `classify_game` (позиция и ход соперника перед этим ходом).
            if index < len(moves) and not is_obvious(
                board,
                moves[index],
                positions[index - 1] if index > 0 else None,
                moves[index - 1] if index > 0 else None,
            ):
                played.add(moves[index])
        items = list(unique.values())
        total, done = len(items), 0
        evals: list[PositionEval | None] = [None] * total

        # `EnginePool.session()` закрепляет процесс за куском; без него — сам движок.
        sessions: Callable[[], AbstractAsyncContextManager[PositionEngine]] | None = getattr(
            self.engine, "session", None
        )
        parallelism: int = getattr(self.engine, "size", DEFAULT_PARALLELISM)
        chunk = max(1, math.ceil(total / (parallelism * CHUNKS_PER_ENGINE)))
        pending = list(range(0, total, chunk))
        pending.reverse()  # pop() отдаёт куски от начала партии

        def open_session() -> AbstractAsyncContextManager[PositionEngine]:
            if sessions is None:
                return contextlib.nullcontext(self.engine)
            return sessions()

        async def worker() -> None:
            nonlocal done
            while pending:
                start = pending.pop()
                # Процесс берётся на кусок, а не на всю партию: партии в воркере делят пул.
                async with open_session() as engine:
                    for index in range(start, min(start + chunk, total)):
                        board, played = items[index]
                        evals[index] = await self._analyse(
                            engine, board, depth=depth, multipv=multipv, played=played
                        )
                        done += 1
                        if on_progress is not None:
                            on_progress(done, total)

        await asyncio.gather(*(worker() for _ in range(min(parallelism, len(pending)))))
        by_key: dict[str, PositionEval] = {}
        for key, value in zip(unique, evals, strict=True):
            assert value is not None
            by_key[key] = value
        return [
            result if result is not None else by_key[fen_key(board)]
            for board, result in zip(positions, results, strict=True)
        ]

    async def _cached(self, key: str, depth: int, multipv: int) -> PositionEval | None:
        return None if self.cache is None else await self.cache.get(key, depth, multipv)

    async def _store(self, key: str, depth: int, multipv: int, value: PositionEval) -> None:
        if self.cache is not None:
            await self.cache.put(key, depth, multipv, value)
