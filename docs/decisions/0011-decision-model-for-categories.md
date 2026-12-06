# 0011 A decision model suggests categories on top of the keyword rules

**Status:** accepted · Builds the external AI fallback of the proposal (chapter 2, «Kategorisierung») that [0003](0003-textract-primary.md) kept in reserve

## Context

The proposal files items by keyword rules and keeps an external AI API in reserve «falls die Erkennungsqualität nicht genügt». The [categorization benchmark](../benchmark/results.md) measured the rules on 21 receipts they had never seen: 56.9 % of items right, 39 % left in «Sonstiges». The target is 90 %. Five decision models (OpenRouter Decisions API) were measured on the same items under a [protocol](../benchmark/protocol.md) committed before the test run.

## Decision

- After Textract, the Textract worker (outside the VPC) asks `liquid/d1.3-ultra` for a category per item, with the category definitions of the [label rules](../benchmark/label-rules.md). The answers travel in the result message to the database worker.
- The database worker files an item by its keyword. The model's category replaces «Sonstiges» always, and replaces a keyword category when the model gives it a probability of at least 0.6 (scenario S5). Test result: 81.3 % instead of 56.9 %, and the share of CHF filed correctly rises from 46 % to 84 %.
- The key is a SecureString in Parameter Store (`/bonbon/openrouter-api-key`), read by the worker at run time, as the proposal planned. Without it, or when the model fails or takes longer than 6 s, the keywords file every item alone.
- Model, prompt, definitions and threshold are frozen in `bonbon/receipts/suggestions.py`. A test keeps the definitions identical to the label rules.

## Consequences

- The proposal lets the AI file only items without a keyword match (S3: 76.4 %). S5 also lets it correct a confident keyword miss, which is where most of the CHF gain comes from. With `OVERRIDE_AT` above 1, the code does exactly S3.
- Item names leave AWS for OpenRouter: product names only, plus the store name. No user, household or amount.
- Cost about $0.0002 per receipt. OpenRouter enforces the spending limit on the key («striktes Kostenlimit» in the proposal).
- Corrections still only change the database; nothing is trained. The test set is small (123 items): the model scores are ±7–13 points.
