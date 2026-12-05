"""Assign a category to a receipt item from the keyword rule table (issues #23, #83).

The database worker (ProcessResultFunction, inside the VPC) calls categorize() for every item
it writes. A rule maps a keyword to a category; an item that matches no keyword gets 'Sonstiges'.

Matching is accent- and umlaut-insensitive (#83): both the item name and the keyword are folded
(lowercased, diacritics stripped) before comparison, so 'Gruyère'/'Gruyere'/'GruyAra'-style OCR
and ä/a all match the same keyword.

When several keywords match, the one whose match ends furthest right in the item name wins,
ties broken by the longer keyword. German compounds put the head noun last ('Apfelsaft' is a
juice, 'Erdbeerjoghurt' a yoghurt), so the rightmost match is the right category.

The rules are seeded by the migrations and change rarely, so they are loaded once per Lambda
container and cached.
"""

import unicodedata
from functools import cache

from bonbon import db

DEFAULT_CATEGORY = "Sonstiges"


def _fold(text: str) -> str:
    """Lowercase and strip diacritics (ä->a, é->e, î->i): robust against umlauts and OCR accents."""
    text = text.casefold()
    return "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))


@cache
def _rules() -> list[tuple[str, str]]:
    """(keyword, category_name) pairs; loaded once per container."""
    rows = db.query(
        "SELECT r.keyword, c.name FROM category_rules r JOIN categories c ON c.id = r.category_id"
    )
    return [(keyword, name) for keyword, name in rows]


def reset() -> None:
    """Forget the cached rules (used by tests; a container reload would do the same)."""
    _rules.cache_clear()


def categorize(item_name: str, rules: list[tuple[str, str]] | None = None) -> str:
    """Category name for one item; DEFAULT_CATEGORY if no keyword matches.

    Accent/umlaut-insensitive. The match ending furthest right wins (head noun of a German
    compound), ties broken by the longer keyword. `rules` defaults to the seeded rules from the
    database; the quality harness (#24) passes the rules read from the migration files instead.
    """
    rules = rules if rules is not None else _rules()
    name = _fold(item_name)
    best: tuple[int, int] | None = None
    best_category = DEFAULT_CATEGORY
    for keyword, category in rules:
        folded = _fold(keyword)
        start = name.rfind(folded)
        if start == -1:
            continue
        rank = (start + len(folded), len(folded))
        if best is None or rank > best:
            best, best_category = rank, category
    return best_category
