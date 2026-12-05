import pytest
from bonbon import db
from pg8000.exceptions import InterfaceError


class BrokenConnection:
    def __init__(self) -> None:
        self.calls = 0

    def run(self, sql: str, **params: object) -> list[list]:
        self.calls += 1
        raise InterfaceError("connection lost")

    def close(self) -> None:
        pass


def test_a_write_is_not_retried_after_a_dropped_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    broken = BrokenConnection()
    db.reset()
    monkeypatch.setattr(db, "connect", lambda user, password: broken)

    with pytest.raises(InterfaceError):
        db.execute("INSERT INTO tombstones (user_id) VALUES ('user-1')")
    # The statement may have been applied before the connection dropped: never send it twice.
    assert broken.calls == 1


def test_a_read_is_retried_once_on_a_new_connection(database: object) -> None:
    db.execute("INSERT INTO categories (name) VALUES ('Probe')")
    db.connection().close()  # like a database restart between invocations

    assert db.query("SELECT name FROM categories WHERE name = 'Probe'") == [["Probe"]]
