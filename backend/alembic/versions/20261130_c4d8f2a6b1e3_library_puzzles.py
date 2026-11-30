"""library puzzles

Пазлы из открытой базы Lichess: общая таблица `library_puzzles`, ссылка на неё из
`puzzles.library_id` (копия пазла у пользователя), рейтинг в пазлах у пользователя.

Revision ID: c4d8f2a6b1e3
Revises: a9b3e5c7d1f2
Create Date: 2026-11-30 16:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "c4d8f2a6b1e3"
down_revision: str | Sequence[str] | None = "a9b3e5c7d1f2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "library_puzzles",
        sa.Column("id", sa.String(length=16), nullable=False),
        sa.Column("fen", sa.String(length=100), nullable=False),
        sa.Column("moves_uci", postgresql.ARRAY(sa.String(length=8)), nullable=False),
        sa.Column("rating", sa.Integer(), nullable=False),
        sa.Column("rating_dev", sa.SmallInteger(), nullable=False),
        sa.Column("popularity", sa.SmallInteger(), nullable=False),
        sa.Column("plays", sa.Integer(), nullable=False),
        sa.Column("themes", postgresql.ARRAY(sa.String(length=32)), nullable=False),
        sa.Column(
            "phase",
            sa.Enum(
                "opening",
                "middlegame",
                "endgame",
                name="phase",
                native_enum=False,
                create_constraint=False,
                length=16,
            ),
            nullable=True,
        ),
        sa.Column("opening", sa.String(length=64), nullable=True),
        sa.CheckConstraint(
            "phase IN ('opening', 'middlegame', 'endgame')", name=op.f("ck_library_puzzles_phase")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_library_puzzles")),
    )
    op.create_index("ix_library_puzzles_rating", "library_puzzles", ["rating"])
    op.create_index(
        "ix_library_puzzles_themes", "library_puzzles", ["themes"], postgresql_using="gin"
    )
    op.add_column("puzzles", sa.Column("library_id", sa.String(length=16), nullable=True))
    op.create_index("ix_puzzles_library_id", "puzzles", ["library_id"])
    op.create_foreign_key(
        op.f("fk_puzzles_library_id_library_puzzles"),
        "puzzles",
        "library_puzzles",
        ["library_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.add_column("users", sa.Column("puzzle_rating", sa.Integer(), nullable=True))
    op.add_column(
        "users", sa.Column("puzzle_rated", sa.Integer(), server_default="0", nullable=False)
    )


def downgrade() -> None:
    op.drop_column("users", "puzzle_rated")
    op.drop_column("users", "puzzle_rating")
    op.drop_constraint(op.f("fk_puzzles_library_id_library_puzzles"), "puzzles", type_="foreignkey")
    op.drop_index("ix_puzzles_library_id", table_name="puzzles")
    op.drop_column("puzzles", "library_id")
    op.drop_index("ix_library_puzzles_themes", table_name="library_puzzles")
    op.drop_index("ix_library_puzzles_rating", table_name="library_puzzles")
    op.drop_table("library_puzzles")
