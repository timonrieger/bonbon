# Categorization benchmark: results

Run on 2026-12-06 under [protocol](protocol.md) version 3, code at `ce5d664` (thresholds fixed and committed before any test prediction). Raw numbers: [`results/test.json`](results/test.json), [`results/dev.json`](results/dev.json). Every model answer is cached in [`results/responses/`](results/responses/). `mise run benchmark test` recomputes everything from the cache.

## Data

| Set | Receipts | Items scored | Left out |
|---|---|---|---|
| Development | 21 | 270 | none |
| Test | 21 (from 45 files; 24 were photos of development receipts or of each other, see [`test-set.json`](results/test-set.json)) | 123 | 4 «kein Artikel» |

Stores in the test set: Aldi, Coop, Lidl, Migros, Denner, Müller, mobilezone, H&M, and receipts whose store Textract didn't read. Part of the test set is non-grocery, which the keyword rules were never written for.

## Human agreement

Two people labelled all 127 test rows on their own, from the [label rules](label-rules.md) and the photos.

| | Rows | Identical | Cohen's κ |
|---|---|---|---|
| All rows | 127 | 72.4 % | 0.69 |
| Rows both labelled as a product | 115 | 77.4 % | 0.75 |

The 35 disagreements were settled along the rules by the first labeller. Against the settled labels, each labeller scores 86.2 % (the first one wasn't favoured: both lost 17 rows). That's the practical ceiling: a single careful human.

## Primary model (`liquid/d1.3-ultra`), test set

95 % intervals from 10,000 bootstrap resamples of whole receipts. Development numbers are for comparison: the rules and thresholds were tuned on them.

| Scenario | Test | 95 % interval | CHF share right | «Sonstiges» | Development |
|---|---|---|---|---|---|
| S0 most frequent category | 17.9 % | 7.9–22.0 | 15.3 % | 0 % | 16.3 % |
| **S1 keywords only (production today)** | **56.9 %** | 43.7–62.8 | 45.9 % | 39.0 % | 85.2 % |
| S2 model only | 82.9 % | 72.8–87.8 | 83.9 % | 8.9 % | 89.6 % |
| S3 model replaces «Sonstiges» | 76.4 % | 64.4–82.9 | 61.4 % | 7.3 % | 89.3 % |
| S4 like S3, only if confidence ≥ 0.55 | 69.9 % | 59.5–75.2 | 58.7 % | 23.6 % | 87.8 % |
| **S5 S3, and the model overrides keywords if confidence ≥ 0.6** | **81.3 %** | 68.6–87.3 | 84.4 % | 8.9 % | 93.0 % |

Pre-registered comparisons (exact McNemar test; items only one of the two gets right):

| Comparison | Only first right | Only second right | p |
|---|---|---|---|
| **S5 vs S1** (primary question) | 32 | 2 | < 0.0001 |
| S3 vs S1 | 25 | 1 | < 0.0001 |
| S5 vs S3 | 7 | 1 | 0.07 |

Recall per category, keywords (S1) → model only (S2): Brot & Backwaren 67 → 100 %, Fleisch & Fisch 69 → 81 %, Früchte & Gemüse 70 → 100 %, Getränke 60 → 100 %, Grundzutaten 33 → 67 %, Milchprodukte & Eier 73 → 91 %, Süsswaren & Snacks 24 → 65 %, Tiefkühl & Konserven 50 → 100 %. Full confusion matrices are in `test.json`.

## All models, test set

| Model | S1 | S2 | S3 | S5 | t₂ | Same answer on a second run | Cost per receipt |
|---|---|---|---|---|---|---|---|
| `liquid/d1.3-ultra` (primary) | 56.9 % | 82.9 % | 76.4 % | 81.3 % | 0.60 | 100 % | $0.0002 |
| `liquid/d1.2` | 56.9 % | 78.0 % | 76.4 % | 78.0 % | 0.85 | 92.1 % | $0.0001 |
| `liquid/d1.2-ultra` | 56.9 % | 76.4 % | 74.8 % | 79.7 % | 0.80 | 100 % | $0.0002 |
| `typesafe/jev-1.14` | 56.9 % | 80.5 % | 77.2 % | 82.9 % | 0.70 | 98.4 % | $0.0003 |
| `cloudflare/clef-flash` | 56.9 % | 74.8 % | 73.2 % | 73.2 % | 0.80 | 97.6 % | $0.0002 |

Every call took under 1.5 s for up to 20 items. The intervals of the model scenarios overlap. With 123 items from 21 receipts, the test set can't rank the models or tell S2 from S5.

## What it means

1. **The keyword rules don't generalize.** They score 85.2 % on the receipts they were tuned on and 56.9 % on new ones. 39 % of new items fall through to «Sonstiges», and only about a quarter of snacks and a third of basic ingredients are found. Under ADR [0003](../decisions/0003-textract-primary.md), that's the case for the external AI fallback.
2. **A decision model fixes most of it.** S5 beats S1 on 32 items and loses on 2. The money share filed correctly rises from 46 % to 84 %. That's the number the dashboard shows.
3. **The model is close to a single human.** 81–83 % against the settled labels, where each labeller reaches 86 %. Of the 23 S5 errors, 13 are on rows where the two labellers disagreed too. On the 89 rows both labellers agreed on, S5 is right on 88.8 %.
4. **S5 is the pre-registered winner, not a clear one.** S2 (model only) scores the same within noise (S2 vs S5: 4 to 2 items, p = 0.69, exploratory). S5 keeps a working result when the API is down: it falls back to S1.

## Limitations

- 21 test receipts, 123 items. Intervals are ±7–13 points. The test set is all the receipts the team had.
- One labeller pair, and both labellers know the project.
- Receipt 21 is skewed on paper: Textract paired some names with a neighbouring row's amount. Rows are labelled by name (protocol v3), so the CHF share for that receipt is approximate.
- The development set was reviewed and the label rules written by people who had seen the development predictions. Development numbers are optimistic, which is why only the test numbers count.
- Exploratory, not pre-registered: keyword accuracy per store ranges from 42 % (Lidl) to 70 % (Aldi). The model scenarios range from 67 % to 91 %.
