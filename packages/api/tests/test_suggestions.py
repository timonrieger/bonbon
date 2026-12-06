import io
import json
import time
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pg
import pytest
from bonbon.receipts import repo, suggestions
from bonbon.receipts.suggestions import Suggestion, choose, suggest

LABEL_RULES = Path(__file__).parents[3] / "docs" / "benchmark" / "label-rules.md"


def label_rules_table() -> list[tuple[str, str, str]]:
    rows = []
    for line in LABEL_RULES.read_text().splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) == 3 and cells[0] != "Category" and not set(cells[0]) <= {"-"}:
            rows.append((cells[0], cells[1], cells[2]))
    return rows


def test_categories_are_the_benchmarked_label_rules() -> None:
    """The model must get the definitions the benchmark measured (docs/benchmark/results.md)."""
    assert label_rules_table() == suggestions.CATEGORIES


def test_categories_are_the_database_categories(database: pg.Database) -> None:
    assert sorted(suggestions.NAMES.values()) == sorted(repo.category_names())


def test_slugs_are_the_benchmarked_ones() -> None:
    assert suggestions.NAMES["fruchte_gemuse"] == "Früchte & Gemüse"
    assert suggestions.NAMES["korperpflege_gesundheit"] == "Körperpflege & Gesundheit"


def s(category: str, probability: float, name: str = "x") -> Suggestion:
    return Suggestion(name=name, category=category, probability=probability)


@pytest.mark.parametrize(
    ("keyword", "suggestion", "chosen"),
    [
        ("Sonstiges", None, "Sonstiges"),
        ("Getränke", None, "Getränke"),
        # The model fills in Sonstiges, however unsure.
        ("Sonstiges", s("Grundzutaten", 0.2), "Grundzutaten"),
        # It overrides a keyword only when it's confident.
        ("Getränke", s("Milchprodukte & Eier", 0.59), "Getränke"),
        ("Getränke", s("Milchprodukte & Eier", 0.6), "Milchprodukte & Eier"),
        # A category the database doesn't know is ignored.
        ("Sonstiges", s("Elektronik", 0.99), "Sonstiges"),
    ],
)
def test_choose(keyword: str, suggestion: Suggestion | None, chosen: str) -> None:
    assert choose(keyword, suggestion) == chosen


def answers(body: dict, choices: dict[int, tuple[str, float]]) -> dict:
    """A Decisions API response answering item i with (slug, probability)."""
    return {
        "answers": {
            f"item_{i:02d}": {
                "type": "choice",
                "choice": slug,
                "probabilities": {slug: probability},
            }
            for i, (slug, probability) in choices.items()
            if f"item_{i:02d}" in body["questions"]
        }
    }


class FakeOpenRouter:
    """Stands in for urlopen: records each request body and answers it."""

    def __init__(self, answer: Any) -> None:
        self.answer = answer
        self.bodies: list[dict] = []

    def __call__(self, request: Any, timeout: float) -> io.BytesIO:
        body = json.loads(request.data)
        self.bodies.append(body)
        assert request.full_url == suggestions.URL
        assert request.headers["Authorization"] == "Bearer key"
        assert timeout <= suggestions.TIMEOUT_S
        return io.BytesIO(json.dumps(self.answer(body)).encode())


def test_suggest_asks_the_benchmarked_model_and_maps_the_answers() -> None:
    fake = FakeOpenRouter(lambda body: answers(body, {0: ("getranke", 0.9), 1: ("teigwaren", 0.4)}))
    with patch.object(suggestions.urllib.request, "urlopen", fake):
        result = suggest("key", "Migros", ["Coca-Cola", "Hörnli"])

    assert result == [
        Suggestion(name="Coca-Cola", category="Getränke", probability=0.9),
        Suggestion(name="Hörnli", category="Teigwaren", probability=0.4),
    ]
    [body] = fake.bodies
    assert body["model"] == "liquid/d1.3-ultra"
    assert body["state"] == "Items from a receipt of a Swiss retailer (Migros)."
    question = body["questions"]["item_01"]
    assert "«Hörnli»" in question["instructions"]
    assert question["criteria"] == suggestions.CRITERIA


def test_suggest_sends_more_than_20_items_in_chunks_and_keeps_their_order() -> None:
    names = [f"item {n}" for n in range(45)]

    def answer(body: dict) -> dict:
        return {
            "answers": {
                key: {"type": "choice", "choice": "getranke", "probabilities": {"getranke": 0.5}}
                for key in body["questions"]
            }
        }

    fake = FakeOpenRouter(answer)
    with patch.object(suggestions.urllib.request, "urlopen", fake):
        result = suggest("key", None, names)

    # The chunks run in parallel, so they arrive in any order.
    assert sorted(len(b["questions"]) for b in fake.bodies) == [5, 20, 20]
    assert [r.name if r else None for r in result] == names
    assert fake.bodies[0]["state"].endswith("(unknown store).")


def test_suggest_leaves_out_unanswered_and_unknown_choices() -> None:
    fake = FakeOpenRouter(lambda body: answers(body, {1: ("elektronik", 0.9)}))
    with patch.object(suggestions.urllib.request, "urlopen", fake):
        assert suggest("key", None, ["a", "b"]) == [None, None]


def test_suggest_returns_nothing_when_the_model_fails() -> None:
    def fail(request: Any, timeout: float) -> None:
        raise OSError("connection refused")

    with patch.object(suggestions.urllib.request, "urlopen", fail):
        assert suggest("key", None, ["a", "b"]) == [None, None]


def test_suggest_gives_up_at_the_deadline() -> None:
    def slow(request: Any, timeout: float) -> None:
        time.sleep(0.5)
        raise AssertionError("too late to matter")

    with (
        patch.object(suggestions, "TIMEOUT_S", 0.05),
        patch.object(suggestions.urllib.request, "urlopen", slow),
    ):
        start = time.monotonic()
        assert suggest("key", None, ["a"]) == [None]
        assert time.monotonic() - start < 0.4
