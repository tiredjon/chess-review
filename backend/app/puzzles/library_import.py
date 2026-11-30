"""`python -m app.puzzles.library_import FILE [--per-bucket N]` — импорт базы пазлов Lichess.

FILE — `lichess_db_puzzle.csv.zst` с https://database.lichess.org/#puzzles (распаковка — утилитой
`zstd`) или уже распакованный `.csv`. Повторный импорт обновляет рейтинги и темы тех же пазлов
и добавляет новые; у пользователей уже показанные пазлы остаются как есть.
"""

import argparse
import asyncio
import io
import subprocess
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import TextIO

import structlog
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.logging import configure_logging
from app.db.models import LibraryPuzzle
from app.db.session import Database
from app.puzzles.library import PER_BUCKET, LibraryRow, select_rows

log = structlog.get_logger(__name__)

BATCH = 2000


@contextmanager
def open_csv(path: Path) -> Iterator[TextIO]:
    if path.suffix != ".zst":
        with path.open(encoding="utf-8", newline="") as file:
            yield file
        return
    proc = subprocess.Popen(["zstd", "-dc", str(path)], stdout=subprocess.PIPE)
    assert proc.stdout is not None
    try:
        yield io.TextIOWrapper(proc.stdout, encoding="utf-8", newline="")
    finally:
        proc.stdout.close()
        proc.wait()


def _values(row: LibraryRow) -> dict[str, object]:
    return {
        "id": row.id,
        "fen": row.fen,
        "moves_uci": list(row.moves_uci),
        "rating": row.rating,
        "rating_dev": row.rating_dev,
        "popularity": row.popularity,
        "plays": row.plays,
        "themes": list(row.themes),
        "phase": row.phase,
        "opening": row.opening,
    }


async def save_batch(session: AsyncSession, rows: list[LibraryRow]) -> None:
    stmt = insert(LibraryPuzzle).values([_values(row) for row in rows])
    excluded = stmt.excluded
    stmt = stmt.on_conflict_do_update(
        index_elements=[LibraryPuzzle.id],
        set_={
            "rating": excluded.rating,
            "rating_dev": excluded.rating_dev,
            "popularity": excluded.popularity,
            "plays": excluded.plays,
            "themes": excluded.themes,
            "phase": excluded.phase,
            "opening": excluded.opening,
        },
    )
    await session.execute(stmt)
    await session.commit()


async def import_file(session: AsyncSession, lines: TextIO, per_bucket: int = PER_BUCKET) -> int:
    total = 0
    batch: list[LibraryRow] = []
    for row in select_rows(lines, per_bucket):
        batch.append(row)
        if len(batch) >= BATCH:
            await save_batch(session, batch)
            total += len(batch)
            batch = []
            log.info("puzzles.library.import", saved=total)
    if batch:
        await save_batch(session, batch)
        total += len(batch)
    return total


async def _main(path: Path, per_bucket: int) -> None:
    db = Database(get_settings().database_url)
    try:
        async with db.sessionmaker() as session:
            with open_csv(path) as lines:
                total = await import_file(session, lines, per_bucket)
        log.info("puzzles.library.done", total=total)
    finally:
        await db.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m app.puzzles.library_import")
    parser.add_argument("file", type=Path)
    parser.add_argument("--per-bucket", type=int, default=PER_BUCKET)
    args = parser.parse_args()
    configure_logging(get_settings())
    asyncio.run(_main(args.file, args.per_bucket))


if __name__ == "__main__":
    main()
