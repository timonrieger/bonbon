#!/usr/bin/env -S uv run --script
# [MISE] description="Measure item recognition quality on the test receipts (#24, #83)"
# [MISE] dir="{{ config_root }}/packages/api"
# /// script
# requires-python = ">=3.14"
# dependencies = ["pg8000"]
# ///
"""Recognition-quality harness for the real test receipts (issues #24, #83).

Category is the priority (not the item name): the team decided categorisation matters, the
printed name need not be read perfectly. So we match a ground-truth item to a parsed item by
its FOLDED name (accent/umlaut-insensitive), and report two separate numbers:

  1. Categorisation quality: of the items whose name was matched, how many got the right
     category. This is the number that matters.
  2. Read rate: how many ground-truth items were matched at all (an OCR misread Textract can't
     line up is counted here, not as a category error).

Rules come from the migration files (no DB needed), applying 0009's rename + keyword moves.
"""

import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path

API = Path(__file__).resolve().parents[2] / "packages" / "api"
DATA = API / "tests" / "data"
sys.path.insert(0, str(API / "src"))

from bonbon.receipts.categories import _fold, categorize  # noqa: E402
from bonbon.receipts.expense import parse_expense  # noqa: E402

TARGET = 0.90


def load_seed_rules() -> list[tuple[str, str]]:
    """(keyword, category) from the migrations, applying later overrides (UNIQUE keyword +
    ON CONFLICT DO UPDATE) plus 0009's category rename and keyword moves (UPDATE statements)."""
    migrations = sorted((API / "src" / "bonbon" / "migrations").glob("*.sql"))
    rules: dict[str, str] = {}
    renames: dict[str, str] = {}
    for path in migrations:
        text = path.read_text()
        for block in re.findall(r"INSERT INTO category_rules.*?;", text, re.DOTALL):
            for kw, cat in re.findall(r"\(\s*'([^']+)',\s*'([^']+)'\)", block):
                rules[kw] = cat
        for new, old in re.findall(
            r"UPDATE categories SET name = '([^']+)' WHERE name = '([^']+)'", text
        ):
            renames[old] = new
        for cat, kwlist in re.findall(
            r"UPDATE category_rules SET category_id =.*?name = '([^']+)'\)"
            r"\s*WHERE keyword IN \(([^)]+)\)",
            text,
            re.DOTALL,
        ):
            for kw in re.findall(r"'([^']+)'", kwlist):
                rules[kw] = cat
    for kw, cat in list(rules.items()):
        if cat in renames:
            rules[kw] = renames[cat]
    assert rules, "no category_rules INSERT found in any migration"
    return list(rules.items())


@dataclass
class ItemError:
    store: str
    name: str
    got: str
    expected: str


def main() -> int:
    rules = load_seed_rules()

    per_store_correct: dict[str, int] = {}
    per_store_total: dict[str, int] = {}
    errors: list[ItemError] = []
    store_hits = date_hits = total_hits = header_count = 0
    read_matched = read_total = 0

    for expected_path in sorted(DATA.glob("*.expected.json")):
        raw_path = expected_path.with_name(expected_path.name.replace(".expected.json", ".json"))
        if not raw_path.exists():
            continue
        expected = json.loads(expected_path.read_text())
        receipt = parse_expense(json.loads(raw_path.read_text()))
        store = expected.get("store") or "Unbekannt"

        header_count += 1
        store_hits += receipt.store == expected.get("store")
        got_date = receipt.purchase_date.isoformat() if receipt.purchase_date else None
        date_hits += got_date == expected.get("purchase_date")
        total_hits += receipt.total_rappen == expected.get("total_rappen")

        # Match ground-truth items to parsed items by FOLDED name (accent/umlaut-insensitive),
        # each parsed item consumed once. Unmatched = not read (counted separately, not as a
        # category error). Category quality is scored only over the matched items.
        exp_items = expected.get("items", [])
        remaining = list(receipt.items)
        read_total += len(exp_items)
        per_store_total.setdefault(store, 0)
        per_store_correct.setdefault(store, 0)

        for want in exp_items:
            folded = _fold(want["name"])
            match = next((it for it in remaining if _fold(it.name) == folded), None)
            if match is None:
                continue  # not read: not a category error, excluded from category quality
            remaining.remove(match)
            read_matched += 1
            per_store_total[store] += 1
            got_cat = categorize(match.name, rules)
            if got_cat == want["category"]:
                per_store_correct[store] += 1
            else:
                errors.append(ItemError(store, want["name"], got_cat, want["category"]))

    _report(
        per_store_correct,
        per_store_total,
        errors,
        header_count,
        store_hits,
        date_hits,
        total_hits,
        read_matched,
        read_total,
    )

    overall_total = sum(per_store_total.values())
    overall_correct = sum(per_store_correct.values())
    rate = overall_correct / overall_total if overall_total else 0.0
    return 0 if rate >= TARGET else 1


def _report(correct, total, errors, n, store_hits, date_hits, total_hits, read_matched, read_total):
    print("=" * 64)
    print(f"Recognition quality — {n} receipt(s), target {TARGET:.0%} of items per store")
    print("=" * 64)
    print(f"Header   store {store_hits}/{n}   date {date_hits}/{n}   total {total_hits}/{n}")
    read_rate = read_matched / read_total if read_total else 0.0
    print(f"Read     {read_matched}/{read_total} ground-truth items matched ({read_rate:.1%})")
    print("-" * 64)
    print("Categorisation quality (of matched items):")
    for store in sorted(total):
        c, t = correct[store], total[store]
        rate = c / t if t else 0.0
        flag = "OK " if rate >= TARGET else "LOW"
        print(f"[{flag}] {store:24} {c:4}/{t:<4} {rate:6.1%}")
    overall_t = sum(total.values())
    overall_c = sum(correct.values())
    overall = overall_c / overall_t if overall_t else 0.0
    print("-" * 64)
    print(f"      {'OVERALL':24} {overall_c:4}/{overall_t:<4} {overall:6.1%}")
    if errors:
        print("Category errors (expected -> got), matched items only:")
        for e in errors:
            print(f"  [{e.store}] {e.name[:36]:36} {e.expected!r} -> {e.got!r}")


if __name__ == "__main__":
    raise SystemExit(main())
