import hashlib
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import boto3
import pg
import pytest
from bonbon.handlers.process_result import handler
from bonbon.receipts.expense import parse_expense
from bonbon.receipts.results import ExtractedResult, FailedResult
from bonbon.receipts.storage import PENDING_TAG, bucket_name, receipt_key, result_key
from bonbon.receipts.suggestions import Suggestion
from conftest import LambdaContext

MIGROS = json.loads((Path(__file__).parent / "data" / "textract_migros.json").read_text())
HASH = hashlib.sha256(b"photo").hexdigest()


def invoke(*bodies: str, receive_count: int = 1) -> Any:
    """Call the worker like the SQS event source would, one message per body."""
    event = {
        "Records": [
            {
                "messageId": f"msg-{i}",
                "body": body,
                "eventSource": "aws:sqs",
                "attributes": {"ApproximateReceiveCount": str(receive_count)},
                "messageAttributes": {},
            }
            for i, body in enumerate(bodies)
        ]
    }
    context: Any = LambdaContext()
    return handler(event, context)


@pytest.fixture(autouse=True)
def env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MAX_RECEIVE_COUNT", "3")


@pytest.fixture
def s3() -> Any:
    client = boto3.client("s3")
    client.create_bucket(Bucket=bucket_name())
    return client


@pytest.fixture
def household_id(database: pg.Database) -> UUID:
    database.sync_user("user-1", "User 1", None)
    return database.create_household("WG", "user-1")


def upload(
    database: pg.Database, s3: Any, household_id: UUID, result: dict = MIGROS, **fields: Any
) -> UUID:
    """A receipt whose file arrived (tagged pending) and whose Textract result is in S3."""
    receipt_id = database.add_receipt(household_id, "user-1", **fields)
    s3.put_object(
        Bucket=bucket_name(),
        Key=receipt_key(str(household_id), str(receipt_id)),
        Body=b"photo",
        Tagging=PENDING_TAG,
    )
    s3.put_object(
        Bucket=bucket_name(),
        Key=result_key(str(household_id), str(receipt_id)),
        Body=json.dumps(result),
    )
    return receipt_id


def extracted(household_id: UUID, receipt_id: UUID, file_hash: str = HASH) -> str:
    return ExtractedResult(
        household_id=household_id,
        receipt_id=receipt_id,
        result_key=result_key(str(household_id), str(receipt_id)),
        file_hash=file_hash,
    ).model_dump_json()


def tags(s3: Any, household_id: UUID, receipt_id: UUID) -> list:
    key = receipt_key(str(household_id), str(receipt_id))
    return s3.get_object_tagging(Bucket=bucket_name(), Key=key)["TagSet"]


def test_extracted_receipt_is_done_with_items_and_keeps_its_file(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    database.set_rules([("joghurt", "Milchprodukte & Eier"), ("chips", "Snacks")])
    receipt_id = upload(database, s3, household_id)

    assert invoke(extracted(household_id, receipt_id)) == {"batchItemFailures": []}

    receipt = database.receipt(receipt_id)
    assert (receipt.status, receipt.store, receipt.total_rappen) == ("done", "Migros", 18570)
    assert receipt.purchase_date is None
    assert receipt.file_hash == HASH
    assert len(receipt.items) == 43
    categorized = {item.name: item.category for item in receipt.items}
    assert categorized["MClass Joghurt Mokka"] == "Milchprodukte & Eier"
    assert categorized["Paprika Wave Chips"] == "Snacks"
    assert categorized["Bananen"] == "Sonstiges"
    assert tags(s3, household_id, receipt_id) == []


def test_model_suggestions_fill_in_sonstiges_and_override_when_confident(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    database.set_rules([("joghurt", "Milchprodukte & Eier"), ("chips", "Getränke")])
    receipt_id = upload(database, s3, household_id)
    names = [item.name for item in parse_expense(MIGROS).items]
    model = {
        # Keyword match, model unsure: the keyword stays.
        "MClass Joghurt Mokka": ("Getränke", 0.5),
        # Keyword match, model confident: the model wins.
        "Paprika Wave Chips": ("Süsswaren & Snacks", 0.9),
        # No keyword: the model fills in, however unsure.
        "Bananen": ("Früchte & Gemüse", 0.3),
    }
    suggestions: list[Suggestion | None] = [
        Suggestion(name=name, category=model[name][0], probability=model[name][1])
        if name in model
        else None
        for name in names
    ]
    # A suggestion made for another name (the items moved) is ignored.
    gruyere = names.index("Le Gruyère 130g")
    suggestions[gruyere] = Suggestion(name="Bananen", category="Teigwaren", probability=1.0)
    message = ExtractedResult.model_validate_json(extracted(household_id, receipt_id))
    message.suggestions = suggestions

    assert invoke(message.model_dump_json()) == {"batchItemFailures": []}

    categorized = {item.name: item.category for item in database.receipt(receipt_id).items}
    assert categorized["MClass Joghurt Mokka"] == "Milchprodukte & Eier"
    assert categorized["Paprika Wave Chips"] == "Süsswaren & Snacks"
    assert categorized["Bananen"] == "Früchte & Gemüse"
    assert categorized["Le Gruyère 130g"] == "Sonstiges"


def test_same_file_in_household_is_a_duplicate_without_items(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    database.add_receipt(household_id, "user-1", status="done", file_hash=HASH)
    receipt_id = upload(database, s3, household_id)

    invoke(extracted(household_id, receipt_id))

    receipt = database.receipt(receipt_id)
    assert (receipt.status, receipt.store, receipt.items) == ("duplicate", "Migros", [])
    assert tags(s3, household_id, receipt_id) == []


def test_failed_receipt_with_the_same_file_does_not_count_as_duplicate(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    database.add_receipt(household_id, "user-1", status="failed", file_hash=HASH)
    receipt_id = upload(database, s3, household_id)

    invoke(extracted(household_id, receipt_id))

    assert database.receipt(receipt_id).status == "done"


def test_same_file_in_another_household_is_no_duplicate(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    other = database.create_household("Andere WG", "user-1")
    database.add_receipt(other, "user-1", status="done", file_hash=HASH)
    receipt_id = upload(database, s3, household_id)

    invoke(extracted(household_id, receipt_id))

    assert database.receipt(receipt_id).status == "done"


def test_textract_failure_sets_failed_and_keeps_the_file(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    receipt_id = upload(database, s3, household_id)
    message = FailedResult(
        household_id=household_id, receipt_id=receipt_id, error="UnsupportedDocumentException"
    ).model_dump_json()

    assert invoke(message) == {"batchItemFailures": []}

    receipt = database.receipt(receipt_id)
    assert (receipt.status, receipt.items) == ("failed", [])
    assert tags(s3, household_id, receipt_id) == []


def test_result_with_nothing_extracted_sets_failed_and_keeps_the_file(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    """E.g. a photo of something that isn't a receipt: Textract answers, but finds no total and
    no items. 'done' would put an empty receipt into the list and the reports."""
    nothing = {"ExpenseDocuments": [{"SummaryFields": [], "LineItemGroups": []}]}
    receipt_id = upload(database, s3, household_id, result=nothing)

    assert invoke(extracted(household_id, receipt_id)) == {"batchItemFailures": []}

    receipt = database.receipt(receipt_id)
    assert (receipt.status, receipt.items) == ("failed", [])
    assert tags(s3, household_id, receipt_id) == []


def test_second_delivery_changes_nothing_but_still_removes_the_tag(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    """E.g. the first attempt committed and crashed before it removed the tag."""
    receipt_id = upload(database, s3, household_id, status="done", store="Coop")

    assert invoke(extracted(household_id, receipt_id)) == {"batchItemFailures": []}

    receipt = database.receipt(receipt_id)
    assert (receipt.status, receipt.store, receipt.items) == ("done", "Coop", [])
    assert tags(s3, household_id, receipt_id) == []


def test_deleted_receipt_is_skipped(database: pg.Database, s3: Any, household_id: UUID) -> None:
    receipt_id = upload(database, s3, household_id)
    database.sql("DELETE FROM receipts WHERE id = :id", id=receipt_id)

    assert invoke(extracted(household_id, receipt_id)) == {"batchItemFailures": []}
    # Untouched: with the receipt, its file would be deleted as well.
    assert tags(s3, household_id, receipt_id) == [{"Key": "status", "Value": "pending"}]


def test_receipt_of_another_household_is_not_touched(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    receipt_id = upload(database, s3, household_id)
    other = database.create_household("Andere WG", "user-1")

    invoke(FailedResult(household_id=other, receipt_id=receipt_id, error="x").model_dump_json())

    assert database.receipt(receipt_id).status == "uploaded"


@pytest.mark.parametrize(
    "body",
    [
        "not json",
        json.dumps({"result_key": "textract-results/a/b.json"}),
        json.dumps({"outcome": "done", "household_id": str(UUID(int=1))}),
    ],
)
def test_invalid_message_is_retried(body: str) -> None:
    # Reported as a batch item failure: SQS retries it and moves it to the DLQ after 3 attempts.
    assert invoke(body) == {"batchItemFailures": [{"itemIdentifier": "msg-0"}]}


def test_missing_textract_result_is_retried(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    receipt_id = upload(database, s3, household_id)
    s3.delete_object(Bucket=bucket_name(), Key=result_key(str(household_id), str(receipt_id)))

    result = invoke(extracted(household_id, receipt_id))

    assert result == {"batchItemFailures": [{"itemIdentifier": "msg-0"}]}
    assert database.receipt(receipt_id).status == "uploaded"


def test_last_attempt_marks_the_receipt_failed_and_keeps_its_file(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    receipt_id = upload(database, s3, household_id)
    s3.delete_object(Bucket=bucket_name(), Key=result_key(str(household_id), str(receipt_id)))

    result = invoke(extracted(household_id, receipt_id), receive_count=3)

    # Still a batch item failure, so the message goes to the DLQ (and its alarm fires) ...
    assert result == {"batchItemFailures": [{"itemIdentifier": "msg-0"}]}
    # ... but the member sees a failed receipt instead of one that vanishes after 30 minutes.
    assert database.receipt(receipt_id).status == "failed"
    assert tags(s3, household_id, receipt_id) == []


def test_one_failed_message_does_not_fail_the_others(
    database: pg.Database, s3: Any, household_id: UUID
) -> None:
    receipt_id = upload(database, s3, household_id)

    result = invoke("not json", extracted(household_id, receipt_id))

    assert result == {"batchItemFailures": [{"itemIdentifier": "msg-0"}]}
    assert database.receipt(receipt_id).status == "done"
