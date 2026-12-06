"""SQS worker: one message per receipt, read from the results queue (ADR 0007).

Second stage of the worker split. The Textract Lambda (outside the VPC) stores the raw
AnalyzeExpense JSON in S3 and sends an `ExtractedResult`, or a `FailedResult` when Textract
gave up (bonbon/receipts/results.py). This Lambda runs inside the VPC: it reads the JSON
through the S3 gateway endpoint, writes the receipt to PostgreSQL in one transaction and
removes the `status=pending` tag from the original file
(docs/features/01-upload-processing.md, 02-extraction-categorization.md).

Any error is re-raised so SQS retries, up to MAX_RECEIVE_COUNT. On the last attempt the receipt
is first marked 'failed' (best effort), so it doesn't stay at 'uploaded' and vanish from the
list; the message still lands in the results DLQ, which raises an alarm.
"""

import os

from aws_lambda_powertools import Logger
from aws_lambda_powertools.utilities.batch import (
    BatchProcessor,
    EventType,
    process_partial_response,
)
from aws_lambda_powertools.utilities.batch.types import PartialItemFailureResponse
from aws_lambda_powertools.utilities.data_classes.sqs_event import SQSRecord
from aws_lambda_powertools.utilities.typing import LambdaContext

from bonbon.receipts import repo, storage
from bonbon.receipts.expense import parse_expense
from bonbon.receipts.results import ExtractedResult, FailedResult, parse_result_message

logger = Logger()
# With BatchSize 1 a single failed record is the whole batch; report it as a batch item failure
# (SQS retries it) instead of raising out of the handler. Same as the Textract worker.
processor = BatchProcessor(event_type=EventType.SQS, raise_on_entire_batch_failure=False)


def process_record(record: SQSRecord) -> None:
    # An invalid message raises: SQS retries it and moves it to the results DLQ after 3 attempts.
    # It names no receipt, so there is nothing to mark failed.
    message = parse_result_message(record.body)
    try:
        _finish(message)
    except Exception:
        if int(record.attributes.approximate_receive_count) >= int(os.environ["MAX_RECEIVE_COUNT"]):
            _give_up(message)
        raise


def _give_up(message: ExtractedResult | FailedResult) -> None:
    household_id, receipt_id = str(message.household_id), str(message.receipt_id)
    logger.exception(
        "Storing the receipt failed on the last attempt; marking it failed",
        extra={"household_id": household_id, "receipt_id": receipt_id},
    )
    try:
        if repo.finish_failed(message.household_id, message.receipt_id) != "missing":
            storage.remove_pending_tag(storage.receipt_key(household_id, receipt_id))
    except Exception:
        # The database itself may be the problem; the DLQ alarm still reports the receipt.
        logger.exception("Could not mark the receipt failed", extra={"receipt_id": receipt_id})


def _finish(message: ExtractedResult | FailedResult) -> None:
    household_id, receipt_id = str(message.household_id), str(message.receipt_id)
    if isinstance(message, ExtractedResult):
        receipt = parse_expense(storage.read_json(message.result_key))
        if receipt.is_empty:
            # Textract read the file but found no receipt in it.
            outcome = repo.finish_failed(message.household_id, message.receipt_id)
        else:
            outcome = repo.finish_extracted(
                message.household_id,
                message.receipt_id,
                message.file_hash,
                receipt,
                message.suggestions,
            )
        logger.info(
            "Receipt processed",
            extra={
                "outcome": outcome,
                "empty": receipt.is_empty,
                "items": len(receipt.items),
                "suggestions": sum(s is not None for s in message.suggestions),
                "household_id": household_id,
                "receipt_id": receipt_id,
            },
        )
    else:
        outcome = repo.finish_failed(message.household_id, message.receipt_id)
        logger.warning(
            "Receipt failed in Textract",
            extra={
                "outcome": outcome,
                "error": message.error,
                "household_id": household_id,
                "receipt_id": receipt_id,
            },
        )

    if outcome == "missing":
        # Deleted in the meantime (household or account deletion), together with its file.
        return
    # Also after 'unchanged': if an earlier attempt committed and then crashed, the tag is
    # still there. Every final status keeps its file, so the list can still show it.
    storage.remove_pending_tag(storage.receipt_key(household_id, receipt_id))


@logger.inject_lambda_context
def handler(event: dict, context: LambdaContext) -> PartialItemFailureResponse:
    # Failed records are retried by SQS and land in the DLQ after 3 attempts.
    return process_partial_response(
        event=event, record_handler=process_record, processor=processor, context=context
    )
