"""analysis multipv

Число линий движка в анализе (режимы «быстрый» / «оптимальный» / «максимальная точность»).

Revision ID: b6d2f8a4c0e1
Revises: e7f1a3c5b9d2
Create Date: 2026-12-09 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b6d2f8a4c0e1"
down_revision: str | Sequence[str] | None = "e7f1a3c5b9d2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "analyses",
        sa.Column("multipv", sa.Integer(), server_default="2", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("analyses", "multipv")
