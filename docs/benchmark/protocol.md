# Categorization benchmark: protocol

Question: how well does Bonbon file receipt items into its 13 categories with keyword rules alone, with a decision model alone, and with the combinations below? Written and committed **before anyone has seen the test set**. Any change after that gets a new version of this file, and its numbers are reported as «after seeing the test set».

Version 3, 2026-12-06.

| Version | Change | Seen of the test set at that point |
|---|---|---|
| 1 | First version (`1a9bb61`) | Nothing |
| 2 | Duplicates are also found by total alone when one receipt has no date. `parse_rappen()` now reads amounts followed by a VAT code («8.34 A», «9.50a»); without that, Aldi, Lidl and Müller receipts lost every item, in production as well. Both change which rows are items, not how they're categorized | Store, date, total and item names from Textract, while building the set; no labels, no predictions |
| 3 | Both labellers labelled every test row, so agreement covers all 127 rows instead of a sample. Disagreements were settled along the label rules by the first labeller (@timonrieger), as version 1 planned. New label rule for rows where Textract paired a name with a neighbouring row's amount (receipt 21): the name decides. Code and data moved into the repo | The two labellers' labels; no predictions |

## Data

| Set | What | Used for |
|---|---|---|
| Development | The 21 receipts in `packages/api/tests/data/` (`<name>.json` and `<name>.expected.json`), labels reviewed against the [label rules](label-rules.md) | Tuning the keyword rules (done before, #24, #83), the label rules, the model instructions, and the confidence thresholds |
| Test | Every receipt in the team's collection (`Kassenzettel.zip`, 2026-12-05) that isn't in the development set | One evaluation, nothing else |

Nothing is trained: the keyword rules are hand-written, the decision models are used as they are.

**Building the test set.** Every file in the collection is processed the way the app would process it. HEIC photos are converted to JPEG first (as iOS Safari does when a photo is picked in a browser). Every JPEG or PNG then goes through the app's own `prepareReceiptImage()` (`packages/web/src/features/receipts/receiptImage.ts`), run in headless Chrome, and the result goes to Textract `AnalyzeExpense`, like the app's upload. A single-page PDF goes to Textract unchanged. Excluded, each with a reason in the results: files the app rejects (multi-page PDF, other formats), photos of a receipt that's in the development set, and all but the first photo of the same receipt (same store, date and total, and mostly the same items). The responses are stripped by the `scrub-receipts` hook and stored in `packages/api/tests/data/test/` as `beleg-01.json` to `beleg-21.json`, numbered like the labelling sheet. [`results/test-set.json`](results/test-set.json) lists every file of the collection and why it was left out.

**Unit.** One item is one row as `parse_expense()` stores it (after the #84 fixes), named as Textract read it. That's what the categorization sees in production.

**Labels.** Every test item is labelled by a person following the [label rules](label-rules.md), with the receipt photo at hand and **without** seeing any prediction. A second person labels the same items on their own; the agreement (Cohen's κ and the share of identical labels) is reported, and disagreements are settled by the first labeller along the rules (`labellers.csv` holds both, `labels.csv` the settled labels). Items labelled «kein Artikel» or «unklar» are left out of the accuracy and reported as counts.

## Scenarios

| # | Scenario |
|---|---|
| S0 | Every item gets the most frequent category of the development set (floor) |
| S1 | Keyword rules only (`categorize()`, rules from the migrations), as in production today |
| S2 | Decision model only: the category with the highest probability |
| S3 | Keyword rules; where they give «Sonstiges», the model's category |
| S4 | Like S3, but only where the model's confidence is at least t₁ |
| S5 | Like S3, and the model also replaces a keyword category where its confidence is at least t₂ |

**Models** (OpenRouter Decisions API, `POST /api/alpha/decisions`, one request per receipt with at most 20 items, one `choice` question per item, the 13 categories as options with the definitions from the label rules):

- Primary: `liquid/d1.3-ultra`
- Secondary: `liquid/d1.2`, `liquid/d1.2-ultra`, `typesafe/jev-1.14`, `cloudflare/clef-flash`

The model version answering each request is recorded. **Confidence** means the probability the model gives its chosen category (`probabilities[choice]`), not the API's `confidence` field, which is the gap between the two highest probabilities.

**Thresholds.** For each model, t₁ and t₂ are chosen on the development set from 0.50, 0.55, …, 0.95: the highest development accuracy; on a tie, the higher threshold. They are written into the results before the test run.

## Measures

- **Item accuracy** per scenario, with a 95 % interval from 10,000 bootstrap resamples of whole receipts (items of one receipt aren't independent).
- **CHF accuracy**: the share of the item amounts that land in the right category, which is what the dashboard shows.
- **Per category**: recall, and the confusion matrix for S1 and the best scenario.
- **Paired comparisons** (exact McNemar test on the items where two scenarios disagree), primary model only: S5 vs S1 (primary question), S3 vs S1, S5 vs S3.
- **«Sonstiges» rate** per scenario.
- **Cost and time** per receipt, and whether a second identical run gives the same answers.
- **Human agreement**, as above. It's the ceiling: a scenario can't be meaningfully better than two people agree.

The development numbers are reported next to the test numbers, marked as such, so the gap between them is visible.

## Code

`mise run benchmark fetch <dev|test> [--run 2]`, then `mise run benchmark dev` (writes [`results/thresholds.json`](results/thresholds.json)) and `mise run benchmark test`. The script (`.mise/tasks/benchmark.py`) reads the labels, calls the models once per receipt, caches every raw response in [`results/responses/`](results/responses/), and computes every number above from the cache into `results/dev.json` and `results/test.json`. The commit it ran on is named in the results.
