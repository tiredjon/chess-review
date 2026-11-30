"""middlegame trainer

Попытки тренажёра миттельшпиля: «Ход мастера» по партиям книг и доигрывание своих ошибок.

Revision ID: e7f1a3c5b9d2
Revises: c4d8f2a6b1e3
Create Date: 2026-11-30 20:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e7f1a3c5b9d2"
down_revision: str | Sequence[str] | None = "c4d8f2a6b1e3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "middlegame_attempts",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("goal", sa.String(length=8), nullable=True),
        sa.Column("success", sa.Boolean(), nullable=False),
        sa.Column("score", sa.Integer(), nullable=True),
        sa.Column("max_score", sa.Integer(), nullable=True),
        sa.Column("plies", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_middlegame_attempts_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_middlegame_attempts")),
    )
    op.create_index(
        "ix_middlegame_attempts_user_id_key",
        "middlegame_attempts",
        ["user_id", "source", "key"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_middlegame_attempts_user_id_key", table_name="middlegame_attempts")
    op.drop_table("middlegame_attempts")
