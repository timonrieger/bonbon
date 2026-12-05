"""A throwaway PostgreSQL server for the tests, and helpers to seed and inspect it.

The server comes from the `postgres` tool in packages/api/mise.toml (the RDS version). It is
started once per test session in a temporary directory, the real migrations are applied as the
superuser, and the code under test connects as `bonbon_app`, like the Lambdas do. Every test
starts with empty data tables and the categories and rules the migrations seed.
"""

import os
import shutil
import socket
import subprocess
import tempfile
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any
from uuid import UUID

from bonbon.auth import Role
from bonbon.receipts.models import ReceiptItem, ReceiptStatus
from pg8000.native import Connection

APP_USER = "bonbon_app"
DATABASE = "bonbon"
# Data tables, emptied before every test. categories and category_rules hold seed data from the
# migrations; they are restored from a copy instead (tests may change the rules).
DATA_TABLES = ("households", "users", "tombstones", "join_attempts")


@dataclass
class Server:
    port: int
    directory: Path

    def connect(self, user: str = "postgres") -> Connection:
        return Connection(user, host="127.0.0.1", port=self.port, database=DATABASE)


def _run(*args: str | Path, check: bool = True) -> None:
    subprocess.run([str(a) for a in args], check=check, capture_output=True)


@contextmanager
def server() -> Generator[Server]:
    """Start a PostgreSQL server with the migrations applied; stop and delete it afterwards."""
    if not shutil.which("initdb"):
        raise RuntimeError("PostgreSQL not found: run the tests through mise (`mise run test`)")
    directory = Path(tempfile.mkdtemp(prefix="bonbon-pg-"))
    data = directory / "data"
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    # RDS sorts text like en_US; ICU gives the same order on macOS and Linux.
    _run("initdb", "-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8",
         "--locale-provider=icu", "--icu-locale=en-US", "--locale=C")  # fmt: skip
    options = (
        f"-p {port} -k {directory} -c listen_addresses=127.0.0.1 -c timezone=UTC"
        " -c fsync=off -c synchronous_commit=off -c full_page_writes=off"
    )
    _run("pg_ctl", "-D", data, "-l", directory / "log", "-o", options, "-w", "start")
    try:
        admin = Connection("postgres", host="127.0.0.1", port=port, database="postgres")
        admin.run(f"CREATE DATABASE {DATABASE}")
        admin.close()
        result = Server(port, directory)
        _migrate(result)
        yield result
    finally:
        _run("pg_ctl", "-D", data, "-m", "immediate", "stop", check=False)
        shutil.rmtree(directory, ignore_errors=True)


def _migrate(server: Server) -> None:
    from bonbon.handlers import migrate

    os.environ.update(DB_APP_USER=APP_USER, DB_APP_PASSWORD="test")
    conn = server.connect()
    migrate.migrate(conn)
    for table in ("categories", "category_rules"):
        conn.run(f"CREATE TABLE seed_{table} AS SELECT * FROM {table}")
    conn.close()


def reset(conn: Connection) -> None:
    """Empty the data tables and restore the seeded categories and rules."""
    conn.run(f"TRUNCATE {', '.join(DATA_TABLES)}, categories, category_rules CASCADE")
    for table in ("categories", "category_rules"):
        conn.run(f"INSERT INTO {table} OVERRIDING SYSTEM VALUE SELECT * FROM seed_{table}")


@dataclass
class StoredReceipt:
    household_id: UUID
    uploaded_by: str | None
    status: ReceiptStatus
    store: str | None
    purchase_date: date | None
    total_rappen: int | None
    file_hash: str | None
    created_at: datetime
    processed_at: datetime | None
    items: list[ReceiptItem] = field(default_factory=list)


class Database:
    """Seed and inspect the test database directly, as the superuser, bypassing the code under
    test. Seeding goes through SQL, so a test's setup never depends on the repo function it
    tests."""

    def __init__(self, conn: Connection) -> None:
        self.conn = conn

    def sql(self, statement: str, **params: Any) -> list[list]:
        return self.conn.run(statement, **params)

    # Seeding
    def sync_user(
        self, user_id: str, display_name: str | None = None, email: str | None = None
    ) -> None:
        self.sql(
            "INSERT INTO users (user_id, display_name, email) VALUES (:u, :n, :e)"
            " ON CONFLICT (user_id) DO UPDATE SET display_name = :n, email = :e",
            u=user_id,
            n=display_name or user_id.title(),
            e=email,
        )

    def create_household(self, name: str, owner_id: str) -> UUID:
        [[household_id]] = self.sql(
            "INSERT INTO households (name) VALUES (:n) RETURNING id", n=name
        )
        self.add_member(household_id, owner_id, "owner")
        return household_id

    def add_member(self, household_id: UUID | str, user_id: str, role: Role = "member") -> None:
        if not self.sql("SELECT 1 FROM users WHERE user_id = :u", u=user_id):
            self.sync_user(user_id)
        self.sql(
            "INSERT INTO memberships (household_id, user_id, role) VALUES (:h, :u, :r)",
            h=UUID(str(household_id)),
            u=user_id,
            r=role,
        )

    def tombstone(self, user_id: str) -> None:
        self.sql("INSERT INTO tombstones (user_id) VALUES (:u)", u=user_id)

    def add_category(self, name: str) -> None:
        self.sql("INSERT INTO categories (name) VALUES (:n) ON CONFLICT DO NOTHING", n=name)

    def set_rules(self, rules: list[tuple[str, str]]) -> None:
        """Replace the keyword rules, e.g. [("joghurt", "Milchprodukte & Eier")]."""
        self.sql("DELETE FROM category_rules")
        for keyword, category in rules:
            self.add_category(category)
            self.sql(
                "INSERT INTO category_rules (keyword, category_id)"
                " SELECT :k, id FROM categories WHERE name = :c",
                k=keyword,
                c=category,
            )

    def add_receipt(
        self,
        household_id: UUID | str,
        uploaded_by: str | None = "user-1",
        *,
        status: ReceiptStatus = "uploaded",
        store: str | None = None,
        purchase_date: date | None = None,
        total_rappen: int | None = None,
        file_hash: str | None = None,
        created_at: datetime | None = None,
        processed_at: datetime | None = None,
        items: list[ReceiptItem] | None = None,
    ) -> UUID:
        if uploaded_by and not self.sql("SELECT 1 FROM users WHERE user_id = :u", u=uploaded_by):
            self.sync_user(uploaded_by)
        [[receipt_id]] = self.sql(
            "INSERT INTO receipts (household_id, uploaded_by, status, store, purchase_date,"
            " total_rappen, file_hash, created_at, processed_at)"
            " VALUES (:h, :u, :s, :store, :d, :t, :f, coalesce(:c, now()), :p) RETURNING id",
            h=UUID(str(household_id)),
            u=uploaded_by,
            s=status,
            store=store,
            d=purchase_date,
            t=total_rappen,
            f=file_hash,
            c=created_at,
            p=processed_at,
        )
        for item in items or []:
            self.add_category(item.category)
            self.sql(
                "INSERT INTO receipt_items (receipt_id, position, name, quantity,"
                " unit_price_rappen, amount_rappen, category_id)"
                " SELECT :r, :pos, :n, :q, :up, :a, id FROM categories WHERE name = :c",
                r=receipt_id,
                pos=item.position,
                n=item.name,
                q=item.quantity,
                up=item.unit_price_rappen,
                a=item.amount_rappen,
                c=item.category,
            )
        return receipt_id

    # Inspection
    def receipt(self, receipt_id: UUID | str) -> StoredReceipt:
        rows = self.sql(
            "SELECT household_id, uploaded_by, status, store, purchase_date, total_rappen,"
            " file_hash, created_at, processed_at FROM receipts WHERE id = :id",
            id=UUID(str(receipt_id)),
        )
        assert rows, f"receipt {receipt_id} not in the database"
        items = [
            ReceiptItem(
                position=pos, name=n, quantity=q, unit_price_rappen=up, amount_rappen=a, category=c
            )
            for pos, n, q, up, a, c in self.sql(
                "SELECT i.position, i.name, i.quantity, i.unit_price_rappen, i.amount_rappen,"
                " c.name FROM receipt_items i JOIN categories c ON c.id = i.category_id"
                " WHERE i.receipt_id = :id ORDER BY i.position",
                id=UUID(str(receipt_id)),
            )
        ]
        return StoredReceipt(*rows[0], items=items)

    def receipt_ids(self) -> list[UUID]:
        return [r for [r] in self.sql("SELECT id FROM receipts ORDER BY created_at")]

    def household_exists(self, household_id: UUID | str) -> bool:
        return bool(self.sql("SELECT 1 FROM households WHERE id = :h", h=UUID(str(household_id))))

    def members(self, household_id: UUID | str) -> list[tuple[str, str]]:
        return [
            (u, r)
            for u, r in self.sql(
                "SELECT user_id, role FROM memberships WHERE household_id = :h"
                " ORDER BY role = 'owner' DESC, joined_at",
                h=UUID(str(household_id)),
            )
        ]

    def user(self, user_id: str) -> tuple[str, str | None] | None:
        rows = self.sql("SELECT display_name, email FROM users WHERE user_id = :u", u=user_id)
        return (rows[0][0], rows[0][1]) if rows else None

    def is_tombstoned(self, user_id: str) -> bool:
        return bool(self.sql("SELECT 1 FROM tombstones WHERE user_id = :u", u=user_id))

    def invites(self) -> dict[str, tuple[UUID, datetime, datetime | None]]:
        """code hash -> (household id, expires_at, used_at)"""
        return {
            h: (hh, e, u)
            for h, hh, e, u in self.sql(
                "SELECT code_hash, household_id, expires_at, used_at FROM invite_codes"
            )
        }

    def expire_invite(self, code_hash: str, at: datetime) -> None:
        self.sql("UPDATE invite_codes SET expires_at = :t WHERE code_hash = :h", t=at, h=code_hash)

    def join_attempts(self) -> list[tuple[str, datetime]]:
        return [
            (u, t)
            for u, t in self.sql("SELECT user_id, attempted_at FROM join_attempts ORDER BY id")
        ]

    def add_join_attempts(self, user_id: str, at: datetime, count: int = 1) -> None:
        if not self.sql("SELECT 1 FROM users WHERE user_id = :u", u=user_id):
            self.sync_user(user_id)
        for _ in range(count):
            self.sql(
                "INSERT INTO join_attempts (user_id, attempted_at) VALUES (:u, :t)",
                u=user_id,
                t=at,
            )
