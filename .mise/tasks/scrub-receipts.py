#!/usr/bin/env -S uv run --script
# [MISE] description="Strip personal data from stored Textract responses (the repo is public)"
# /// script
# requires-python = ">=3.14"
# ///
"""Strip stored AnalyzeExpense responses down to what parse_expense() reads.

The test receipts are our own, and the repo is public. A raw response holds the whole printed
receipt: time, branch address, card digits, Cumulus and transaction numbers. This keeps only
the fields bonbon.receipts.expense uses and drops everything else, so any field we don't know
about yet is removed too. If parse_expense() starts reading a new field, add it here.

Rewrites the given files in place and exits 1 if it changed any (like a formatter in prek).
Running it again changes nothing.
"""

import json
import re
import sys
from pathlib import Path

SUMMARY_TYPES = {"VENDOR_NAME", "INVOICE_RECEIPT_DATE", "TOTAL", "AMOUNT_PAID"}
ITEM_TYPES = {"ITEM", "PRICE", "QUANTITY", "UNIT_PRICE", "EXPENSE_ROW"}


def _type(field: dict) -> str:
    return field.get("Type", {}).get("Text", "")


def _summary_field(field: dict) -> dict:
    """The label is only read to spot amounts in EUR, and it can name the card ("Mastercard")."""
    field = dict(field)
    label = field.pop("LabelDetection", {}).get("Text", "")
    if currency := re.findall(r"\bCHF\b|\bEUR\b|€", label):
        field["LabelDetection"] = {"Text": " ".join(currency)}
    return field


def _keep_summary(field: dict) -> bool:
    if _type(field) == "NAME":
        # NAME is also used for the receiver (a person); only the store's name is needed.
        return any("VENDOR" in g.get("Types", []) for g in field.get("GroupProperties", []))
    return _type(field) in SUMMARY_TYPES


def scrub(result: dict) -> dict:
    documents = []
    for doc in result.get("ExpenseDocuments", []):
        groups = [
            {
                "LineItems": [
                    {
                        "LineItemExpenseFields": [
                            f
                            for f in row.get("LineItemExpenseFields", [])
                            if _type(f) in ITEM_TYPES
                        ]
                    }
                    for row in group.get("LineItems", [])
                ]
            }
            for group in doc.get("LineItemGroups", [])
        ]
        documents.append(
            {
                "ExpenseIndex": doc.get("ExpenseIndex"),
                "SummaryFields": [
                    _summary_field(f) for f in doc.get("SummaryFields", []) if _keep_summary(f)
                ],
                "LineItemGroups": groups,
            }
        )
    return {"ExpenseDocuments": documents}


changed = []
for name in sys.argv[1:]:
    path = Path(name)
    if path.name.endswith(".expected.json"):
        continue  # hand-written ground truth, not a Textract response
    before = path.read_text()
    after = json.dumps(scrub(json.loads(before)), indent=1, ensure_ascii=False) + "\n"
    if after != before:
        path.write_text(after)
        changed.append(name)

if changed:
    print("Removed personal data from Textract responses; review and `git add` them:")
    print("\n".join(f"  {name}" for name in changed))
    sys.exit(1)
