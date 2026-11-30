"""chesscom auto sync

Автоимпорт с Chess.com: `users.chesscom_auto_sync_since` — с какого момента новые
партии разбираются автоматически (NULL — выключено), `users.chesscom_synced_at` —
последняя успешная синхронизация.

Revision ID: a9b3e5c7d1f2
Revises: f3a7c2d9e1b4
Create Date: 2026-11-30 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a9b3e5c7d1f2"
down_revision: str | Sequence[str] | None = "f3a7c2d9e1b4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("chesscom_auto_sync_since", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "users", sa.Column("chesscom_synced_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("users", "chesscom_synced_at")
    op.drop_column("users", "chesscom_auto_sync_since")
