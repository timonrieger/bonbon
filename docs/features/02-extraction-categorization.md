# 02 Extraction & categorization (with correction)

**Owners:** @Dam-Mil (worker, Textract), @RR02-rr (correction UI) · **Milestone:** M2 (extraction), M3 (correction)

## Done when

- [x] Extracts store, date, items, unit prices and total (Textract AnalyzeExpense; accuracy is checked with the test set below)
- [x] Two-line items: if Textract doesn't return a name, use the last line of the row's raw text (`EXPENSE_ROW`)
- [x] Every item gets a category from the keyword rule table; no match → "Sonstiges" (rules + `categorize()` in #42; called by the database worker #38)
- [x] A decision model suggests a category per item; it fills in "Sonstiges" and overrides a keyword when confident (≥ 0.6). Without the model, keywords only ([ADR 0011](../decisions/0011-decision-model-for-categories.md), [benchmark](../benchmark/results.md): 81.3 % on unseen receipts instead of 56.9 %)
- [x] Manual correction of store, purchase date, total, items, prices and categories
- [x] Corrections only update the database; nothing is trained
- [x] Test set of ~20 real receipts (#34); categorisation measured separately from the OCR read-rate. Categorisation reaches **85.2 %** against the labels reviewed for the [benchmark](../benchmark/protocol.md), measured on the receipts the rules were tuned on. On 21 unseen receipts it's **56.9 %**; a decision model gets 81–83 % ([benchmark results](../benchmark/results.md))


## Implementation status

### Frontend (`packages/web`) — @RR02-rr

**Implemented** (#16, #26):

- `src/components/ReceiptCorrectionForm.tsx`: correction form for auto-extracted receipt data
  - Edits `store`, `purchase_date`, `total_rappen` and existing item rows
  - Each item row edits `name`, `quantity`, `unit_price_rappen`, `amount_rappen` and `category`. The form uses the choices from `listCategories`.
  - Validates fields locally and sends the generated `ReceiptCorrection` shape to `onSave`. Prices are entered in CHF and sent in integer Rappen, including negative amounts.
  - A refetch of the same receipt keeps unsaved edits.
  - Correction mode includes every receipt item, regardless of the read-only table pagination (#62).
  - New item rows can be added with «Position hinzufügen»; each row can be deleted individually (#85). Both actions respect the 500-item limit.
- The receipt detail header offers the correction action for accessible, processed (`done`) receipts. It opens the form in the items section and focuses the store field. Cancelling or saving returns focus to the header action.
- `src/pages/ReceiptPage.tsx` saves through `updateReceipt`. The response updates the detail cache and invalidates the household's receipt lists, monthly reports and trends.
- Before replacing items, the frontend checks the current item list against the draft's starting snapshot. A write between that check and PATCH can still overwrite a concurrent edit. Closing that window requires a backend version precondition.
- The original image/PDF is hidden by default behind an «Originalbeleg anzeigen» toggle. The original link remains accessible when the preview is open (#85).
- Presigned URLs are renewed automatically before they expire (at 4 of 5 minutes). An image that fails to load also triggers renewal. The manual «Original-Link erneuern» button has been removed (#85). The PDF viewer uses a cached URL for stability; the image preview follows the latest URL.
- «Positionen prüfen» appears in the receipt list and detail view when the sum of item amounts differs from the receipt total. This is advisory only: vouchers (e.g. Cumulus-Bon) cause a legitimate gap and must not block saving (#85).
- «Gelöschtes Konto» replaces «Unbekannt» in the «Hochgeladen von» field when the uploader's account has been deleted (i.e. `uploaded_by_name` is `null`) (#85).

### API (#26)

| Route | Frontend function | What it does |
| --- | --- | --- |
| `PATCH /households/{household_id}/receipts/{receipt_id}` | `updateReceipt` | Corrects `store`, `purchase_date`, `total_rappen` and `items` of a `done` receipt. Omitted fields stay unchanged. `null` clears header fields, and an item list replaces all items. Returns the corrected `ReceiptDetail` |
| `GET /categories` | `listCategories` | All category names, sorted, «Sonstiges» last; the same for every household |

- 404 for non-members and receipts of another household, 409 for receipts that aren't `done` (still processing, failed or duplicate), 422 for an invalid body or a category that isn't in `listCategories`.
- Item names and categories are trimmed and must not be empty; quantity > 0 (three decimals kept); positions unique; amounts may be negative.
- The total is never computed from the items: vouchers are often not line items (see Notes).
- One transaction; the reports sum at query time, so the dashboard shows the correction immediately.
- `ReceiptSummary` and `ReceiptDetail` include `items_total_rappen` (sum of all item amounts, `null` when there are no items). The list endpoint computes this in a correlated subquery, avoiding N+1 requests (#85).

### Backend (`packages/api`) — @nosernoel, @Dam-Mil

**Implemented** (#22): `bonbon/receipts/expense.py` turns the AnalyzeExpense JSON into what the database worker stores. Tested with a real Migros receipt (`tests/data/textract_migros.json`). Nothing is guessed; what can't be read stays `NULL` until a member corrects it.

- Store: `VENDOR_NAME` (or `NAME` in the vendor group). If any vendor name or other header field contains Migros, Coop, Aldi, Lidl or LANDI, the store is exactly that name, so «MIGROS» and «Genossenschaft Migros Ostschweiz» add up in the report per store, and a Coop receipt that prints the branch first («St. Gallen Bahnhof», then «coop») counts as Coop (#84). Any other store keeps the first line of its first vendor name as printed.
- Date: `INVOICE_RECEIPT_DATE` as `17.11.2026`, `17.11.26`, `17/11/2026` or ISO, a time after it is ignored; anything else is `NULL`.
- Total: the first `TOTAL` in CHF, else `AMOUNT_PAID`. Totals in another currency (Migros prints «Total in EUR») are skipped by Textract's `Currency` code or the label. Never summed up from the items.
- Amounts in Rappen, also `CHF 12.50`, `12,50`, `1'234.50`, deductions as `-1.20` or `20.00-`, and amounts followed by the VAT code Aldi, Lidl and Müller print (`8.34 A`, `9.50a`). Before that was read, such receipts lost every item.
- Items: name from `ITEM`, else the last line of `EXPENSE_ROW`; `PRICE` is the line amount, `UNIT_PRICE` stays as printed (per kg for weighed goods, before the reduction for reduced items); quantity from `QUANTITY`, else from an «n x price» in the row text when n × price is the line amount (Lidl prints «2 x 0.69» below the item, #84), else 1. Rows without a price are left out, and so are rows that repeat a sum: a name that is only «Total», «Zwischensumme», «Subtotal» or «Dein Lidl Preis», or a row whose amount equals both the receipt total and the sum of all other rows (#84). «Total Gallenseife» stays an item.
- A result with neither a total nor any item (e.g. a photo that isn't a receipt) ends as `failed`, not `done` (#84).
- Category: `categorize()` from `bonbon/receipts/categories.py` (#42), called before the transaction because it loads its rules from the database once per container. `choose()` from `bonbon/receipts/suggestions.py` then applies the decision model's suggestion from the result message: it replaces «Sonstiges», and a keyword category when the model is at least 60 % sure ([ADR 0011](../decisions/0011-decision-model-for-categories.md)).

**Implemented** (@Dam-Mil):

- Textract Lambda: `AnalyzeExpense`, raw JSON to S3, result on the queue (#41). It also asks `liquid/d1.3-ultra` (OpenRouter Decisions API) for a category per item, with the key from Parameter Store, 20 items per request, at most 6 s; any failure leaves the suggestions empty
- Categorization uses a fixed list of 13 categories and keyword rules. In `categorize()`
  (`bonbon/receipts/categories.py`), the match ending furthest right wins (head noun of a German
  compound), ties broken by the longer keyword, no match → `Sonstiges` (#42). Matching is
  accent/umlaut-insensitive: names and keywords are folded (Unicode NFKD, combining marks
  stripped) before comparison, so `Gruyère`/`gruyere`/`GRUYERE` and `Spätzle`/`Spaetzle` all match.
- The categories (migrations 0006–0010): Früchte & Gemüse, Milchprodukte & Eier, Brot & Backwaren,
  Fleisch & Fisch, Teigwaren, Getränke, Süsswaren & Snacks, Tiefkühl & Konserven, Grundzutaten,
  Haushalt & Reinigung, Haushaltswaren, Körperpflege & Gesundheit, Sonstiges. Issue #83 replaced
  the vague «Grundnahrungsmittel» with «Grundzutaten», split pasta into its own «Teigwaren»,
  and added «Haushaltswaren» for durable non-food (batteries, candles). Priority rules keep the
  categories roughly disjoint: preserved form beats content (tin/jar/frozen → Tiefkühl & Konserven),
  drinkable → Getränke, durable non-food → Haushaltswaren.


**Recognition quality** (#24, #83): `mise run quality` compares stored Textract responses with
ground truth in `packages/api/tests/data/<name>.expected.json`. It reports **two separate
metrics**, because categorisation has priority over OCR spelling (categories drive the spending
report): the **read-rate** (share of ground-truth items whose name Textract read well enough to
match) and the **categorisation quality** (of the matched items, the share `categorize()` filed
correctly). Scoring categorisation only over matched items keeps OCR misreads from being counted
as category errors.

On the test set (21 receipts with ground truth across Migros, Coop, Aldi, Lidl, LANDI; the first
three rows were measured on 19 of them, before `textract_migros` and `medien` rejoined the set):

| | Read-rate | Categorisation |
|---|---|---|
| Old scheme (before #83) | — | ~42 % (rest fell through to «Grundnahrungsmittel»/Sonstiges) |
| New categories (0009) | 70.5 % | 74.0 % |
| After tuning (0010) | 70.5 % | 89.9 % |
| All 21 receipts (2026-12-05) | 74.0 % | 88.9 % (240/270) |
| Labels reviewed against the [label rules](../benchmark/label-rules.md) (2026-12-06) | 74.0 % | **85.2 %** (230/270) |

Per store, reviewed labels: Aldi 100 %, Coop 88.5 %, LANDI 100 %, Lidl 80 %, Migros 84.8 %. The review settled 30 labels that contradicted each other or the rules (the same product filed under two categories, soups under Grundzutaten, tins under Früchte & Gemüse); the rules had been tuned partly to those labels. Textract
reads date and total on all 21 receipts, and the store on 18 (13 before #84 took the chain name over the branch; the other three have no vendor field at all).

**This is a training-set score.** The keyword rules were tuned on these same receipts. On 21
receipts they had never seen, they file 56.9 % of items correctly and leave 39 % in Sonstiges
([benchmark results](../benchmark/results.md)). The
remaining errors are either OCR misreads (a read-rate problem, not categorisation) or cases that
can only be fixed with a brand-specific exception, which we avoid (see below).

**Keyword limitation.** Keyword rules are deterministic and explainable, but a few items cannot be
fixed without an Extrawurst that would break another item. `categorize()` picks the keyword whose
match ends furthest right, so in `Chips Paprika` the correct-elsewhere `paprika` (→ Früchte &
Gemüse) beats `chips`, and in `Farmer Crunchy Honig` the `honig` (→ Grundzutaten) beats a snack
keyword. `M-Drink` (UHT milk) is caught by the generic `drink` keyword that Haferdrink/Sojadrink
need. These stay wrong on purpose and land in Sonstiges or a neighbouring category; a member can
correct them, and corrections only touch that receipt (nothing is trained).

**Light ML model, benchmarked (not shipped).** We benchmarked a small scikit-learn classifier
(char n-gram TF-IDF + logistic regression, split per receipt) against the keyword rules on the
same labelled items. The rules scored ~66 %, the model ~84 % (≈ +18 points, above the ~8-point
noise floor at n≈348). The gain comes mostly from feeding the keyword list in as extra training
examples — «ML on receipts only» (~68 %) is level with the rules. A model in production would be a
scope change versus the proposal (keyword-based, «nothing is trained»), so it stays a documented
option for a team/ADR decision, not part of #83. The benchmark is a throwaway script, not in the repo. The later [categorization benchmark](../benchmark/results.md) chose a decision model instead, which needs no training.


The test receipts are our own and the repo is public, so the `scrub-receipts` pre-commit hook
(`.mise/tasks/scrub-receipts.py`) strips every stored Textract response down to the fields
`parse_expense()` reads: store name, date, totals (labels reduced to the currency) and item rows.
Time, address, phone, payment card, Cumulus and other fields are dropped, including any field it
doesn't know. If `parse_expense()` starts reading a new field, add it to the hook's allowlist.


## Verification

- For #62, the desktop and mobile pagination fixture passed the correction scenario starting on page 3. The form showed all 41 items, the PATCH preserved the complete ordered list with the last item corrected, and saving or cancelling returned to page 1. See [dashboard verification](03-dashboard.md#verification).
- On 2026-11-20, a separate manual test on the live `bonbon-dev` stack verified that a processed Migros receipt showed a purchase date of 09.05.2018 and a total of CHF 26.00. The detail view displayed the original image and extracted items.
- On 2026-11-30, the end-to-end test on `bonbon-prod` (commit `3531026`) with real Migros, Coop and Lidl receipts got store, date and total right on every receipt. Corrections from the detail page reached the dashboard right away. Item-level problems found there are tracked in #84 (subtotal line as an item, lost quantity on `2 x` lines, branch instead of chain name) and #83 (categories). On a slightly tilted phone photo, Textract paired item names with neighbouring prices (#85 adds a hint).
- An item category was corrected through the live PATCH API. The correction persisted after a full browser reload and appeared in the [dashboard](03-dashboard.md#verification).
- For #61, the developer confirmed successful desktop and mobile browser tests, including keyboard activation of the header action. A manual browser fixture (removed on 2026-12-05) covered header layout and access for non-uploaders, keyboard activation and focus after cancellation, focus after a successful save, processing and failed states, and denied or revoked household access.

## Rules

- Every member of the household can correct any receipt, not only the uploader.

## Notes

- Spending per category adds up the items, the month and store totals add up the receipt totals. They can differ: Textract doesn't return vouchers such as Migros Cumulus-Bons as line items (on the test receipt the items add up to 215.70, the total is 185.70). We keep both as read and check how often this happens with the test set (#24).

- Textract is confirmed available in the Learner Lab (SW5 test, ~3.3 s per call, 5 calls/s limit).
- The external AI API is used for categories only, with its key in SSM Parameter Store and a spending limit on the key. Extraction stays with Textract. The benchmark showed the keyword rules alone aren't good enough on new receipts ([ADR 0011](../decisions/0011-decision-model-for-categories.md)).
