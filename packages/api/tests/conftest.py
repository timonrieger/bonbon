import json
import os
from collections.abc import Iterator
from typing import Any

import pg
import pytest
from moto import mock_aws
from pg8000.native import Connection

os.environ.update(
    AWS_DEFAULT_REGION="us-east-1",
    AWS_ACCESS_KEY_ID="testing",
    AWS_SECRET_ACCESS_KEY="testing",
    POWERTOOLS_SERVICE_NAME="bonbon-test",
    RECEIPTS_BUCKET="bonbon-receipts-test",
    # The test server trusts local connections; see tests/pg.py.
    DB_USER="bonbon_app",
    DB_PASSWORD="test",
)


@pytest.fixture(autouse=True)
def aws() -> Iterator[None]:
    """Fake AWS for every test, so nothing ever reaches a real account."""
    with mock_aws():
        yield


@pytest.fixture(scope="session")
def postgres() -> Iterator[pg.Server]:
    """One PostgreSQL server per test session, see tests/pg.py."""
    with pg.server() as server:
        yield server


@pytest.fixture(scope="session")
def admin(postgres: pg.Server) -> Iterator[Connection]:
    conn = postgres.connect()
    yield conn
    conn.close()


@pytest.fixture(autouse=True)
def database(
    postgres: pg.Server, admin: Connection, monkeypatch: pytest.MonkeyPatch
) -> Iterator[pg.Database]:
    """Empty data tables, and the code under test connected as bonbon_app (like the Lambdas)."""
    from bonbon import auth, db
    from bonbon.receipts import categories

    pg.reset(admin)
    monkeypatch.setattr(db, "connect", lambda user, password: postgres.connect(pg.APP_USER))
    # Every test starts like a cold start: a new connection and empty per-container caches.
    db.reset()
    categories.reset()
    monkeypatch.setattr(auth, "_synced", {})
    yield pg.Database(admin)
    db.reset()


class LambdaContext:
    function_name = "test"
    memory_limit_in_mb = 128
    invoked_function_arn = "arn:aws:lambda:us-east-1:123456789012:function:test"
    aws_request_id = "test"


def api_request(
    handler: Any,
    method: str,
    path: str,
    *,
    user: str = "user-1",
    body: dict | None = None,
    query: dict[str, str] | None = None,
    claims: dict[str, str | None] | None = None,
) -> tuple[int, Any]:
    """Call a Lambda handler like API Gateway would, signed in as `user`.

    `claims` replaces the ID token's name and e-mail (default: a name derived from `user`).
    """
    claims = {"sub": user, "email": f"{user}@example.ch", "name": user.title(), **(claims or {})}
    event = {
        "httpMethod": method,
        "path": path,
        "resource": path,
        "headers": {"Content-Type": "application/json"},
        "multiValueHeaders": {},
        "queryStringParameters": query,
        "multiValueQueryStringParameters": {k: [v] for k, v in query.items()} if query else None,
        "pathParameters": None,
        "body": json.dumps(body) if body is not None else None,
        "isBase64Encoded": False,
        "requestContext": {"authorizer": {"claims": claims}, "stage": "api"},
    }
    response = handler(event, LambdaContext())
    return response["statusCode"], json.loads(response["body"]) if response["body"] else None
