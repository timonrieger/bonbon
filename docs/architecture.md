# Architecture

Serverless and event-driven on AWS (Learner Lab, `us-east-1`), defined in one SAM template, [`template.yaml`](../template.yaml). The [proposal](project/kassenzettel.md) (chapter 2) gives the original reasoning; where the built system differs from it, [Deviations from the proposal](#deviations-from-the-proposal) says how and why. Keep this page in sync with `template.yaml`.

## Components

```mermaid
flowchart LR
  web[React SPA<br/>Amplify Hosting] -->|sign in, SRP| cognito[Cognito User Pool]
  web -->|HTTPS + JWT| api[API Gateway REST<br/>Cognito authorizer]
  web -->|presigned PUT / GET| s3[(S3 receipts bucket<br/>private, encrypted)]

  api --> users[Users Lambda]
  users -->|disable account| cognito
  users --> delq[Deletion SQS + DLQ]
  delq --> delacc[DeleteAccount Lambda]
  delacc -->|delete account| cognito

  s3 -->|ObjectCreated| rq[Receipts SQS + DLQ]
  rq --> textract_fn[ProcessReceipt Lambda<br/>reserved concurrency 10]
  textract_fn --> textract[Textract AnalyzeExpense]
  textract_fn -->|item names| openrouter[OpenRouter decision model<br/>external]
  textract_fn -->|key| ssm[SSM Parameter Store]
  textract_fn -->|raw JSON| s3
  textract_fn --> resq[Results SQS + DLQ]

  subgraph vpc[Default VPC, no internet access]
    fns[Households, Receipts,<br/>Reports Lambdas]
    dbworker[ProcessResult Lambda]
    cleanup[DeleteCleanup Lambda]
    migrate[Migrate Lambda]
    rds[(RDS PostgreSQL 18<br/>db.t4g.micro)]
    fns --> rds
    dbworker --> rds
    cleanup --> rds
    migrate --> rds
  end

  api --> fns
  resq --> dbworker
  delacc -->|invoke| cleanup
  dbworker -.->|S3 gateway endpoint| s3
  cleanup -.->|S3 gateway endpoint| s3
  fns -.->|S3 gateway endpoint| s3
  secrets[Secrets Manager<br/>DB credentials] -.->|resolved at deploy| vpc
  cw[CloudWatch<br/>logs, dashboard,<br/>3 DLQ alarms] -.- rq & resq & delq
```

Lambdas that talk to the database run inside the default VPC, which has no internet access and no paid interface endpoints. Everything that needs another AWS API (Textract, Cognito, SQS) runs outside it. The two sides meet through SQS, a synchronous Lambda invoke and the free S3 gateway endpoint ([0007](decisions/0007-worker-split-and-db-credentials.md)).

| Component | Template resources | Code | Owner |
|---|---|---|---|
| Sign-in | `UserPool`, `UserPoolClient` | `packages/web` (Amplify Auth) | @timonrieger |
| REST API, JWT check | `Api` (17 routes) | `bonbon/http.py`, `bonbon/auth.py` | @timonrieger, @nosernoel |
| Households, invites, members | `HouseholdsFunction` | `bonbon/households/` | @nosernoel |
| Receipts: upload URL, list, detail, correction, categories | `ReceiptsFunction` | `bonbon/receipts/routes.py`, `repo.py` | @nosernoel |
| Reports: month, trend | `ReportsFunction` | `bonbon/reports/` | @nosernoel |
| Receipt storage | `ReceiptsBucket`, `ReceiptsBucketPolicy` | `bonbon/receipts/storage.py` | @timonrieger |
| Extraction (stage 1, outside the VPC) | `ReceiptsQueue` + DLQ, `ProcessReceiptFunction` | `bonbon/handlers/process_receipt.py` | @Dam-Mil |
| Storing results, categorization (stage 2, in the VPC) | `ResultsQueue` + DLQ, `ProcessResultFunction` | `bonbon/handlers/process_result.py`, `bonbon/receipts/expense.py`, `categories.py` | @Dam-Mil |
| Account deletion | `UsersFunction`, `DeletionQueue` + DLQ, `DeleteAccountFunction`, `DeleteCleanupFunction` | `bonbon/users/`, `bonbon/handlers/delete_*.py` | @Dam-Mil |
| Database | `Database`, `DbSubnetGroup`, `DbSecurityGroup`, `LambdaSecurityGroup`, `DbMasterSecret`, `DbAppSecret`, `MigrateFunction` | `bonbon/db.py`, `bonbon/migrations/` | @nosernoel |
| Monitoring | `MonitoringDashboard`, three DLQ alarms | | @schmid277 |
| Frontend hosting | `WebApp`, `WebBranch` (prod only, [0008](decisions/0008-frontend-on-amplify-hosting.md)) | `packages/web` | @timonrieger |

## Upload flow

1. Frontend asks the API for a presigned URL (`createReceipt`). The API inserts the receipt row (status `uploaded`) and puts its id in the S3 key: `households/<householdId>/receipts/<receiptId>` (built by `bonbon/receipts/storage.py`). The URL is signed locally, so the VPC Lambda needs no route to S3. Content type, size (max. 5 MB) and the tag `status=pending` are part of the signature.
2. Frontend uploads directly to S3 with a `PUT` and the returned `upload_headers`. The request ends there.
3. S3 event (keys under `households/`) → SQS → ProcessReceipt Lambda, one message at a time, max 10 in parallel. It runs outside the VPC, calls Textract, stores the raw result in S3 under `textract-results/<householdId>/<receiptId>.json` (outside `households/`, so it doesn't trigger itself; deleted after 30 days), asks the decision model for a category per item ([0011](decisions/0011-decision-model-for-categories.md); best effort, at most 6 s) and sends a message to the results queue: `{"outcome": "extracted", household_id, receipt_id, result_key, file_hash, suggestions}` (SHA-256 of the file, lowercase hex; one suggestion per item, empty without the model), or `{"outcome": "failed", household_id, receipt_id, error}` when Textract fails for good. Both are Pydantic models in `bonbon/receipts/results.py`, shared by both Lambdas.
4. Results queue → ProcessResult Lambda inside the VPC. In one transaction guarded by `status = 'uploaded'` it parses the Textract JSON, categorizes the items by keyword rules and the model's suggestions (`choose()` in `bonbon/receipts/suggestions.py`), writes receipt and items and sets `done`, `failed` or `duplicate` (same file hash in the same household), so a second delivery changes nothing and a crash leaves no half-written receipt. After the commit it removes the `status=pending` tag from the file, so the lifecycle rule keeps it.
5. The frontend polls the receipt until it reaches a final status and shows it in the app. There are no e-mail notifications (see deviations).
6. Errors are retried by SQS, three attempts per queue. On the last attempt both workers mark the receipt `failed` before the message goes to the queue's dead-letter queue, where a CloudWatch alarm reports it. A receipt still `uploaded` after 30 minutes never got its file (the upload was abandoned); the list hides it.

## Account deletion flow

1. `DELETE /users/me` (Users Lambda, outside the VPC) puts a job on the deletion queue, then disables the Cognito account, so the user is locked out immediately.
2. DeleteAccount Lambda (outside the VPC) invokes DeleteCleanup (inside the VPC) synchronously. Cleanup writes a tombstone (which rejects any still-valid token), deletes the files and rows of households where the user is the only member, leaves shared households (the longest member becomes owner) and deletes the `users` row. Receipts in shared households stay, without an uploader.
3. DeleteAccount then deletes the Cognito account. Every step is idempotent, so SQS can retry the whole job; after three attempts it lands in the deletion DLQ with its alarm. Details and the order of steps: [features/05](features/05-account-deletion.md).

## Data model

PostgreSQL on RDS, database `bonbon`, schema in [`packages/api/src/bonbon/migrations/`](../packages/api/src/bonbon/migrations/) ([0006](decisions/0006-postgresql-on-rds.md)). Amounts are integers in Rappen. User ids are Cognito ids (`sub`). Cognito handles sign-in; the `users` table keeps the display name and e-mail from the ID token, synced on every request in `bonbon/auth.py`.

| Table | Key | Notes |
|---|---|---|
| `users` | `user_id` (Cognito `sub`) | display_name (token `name`, or the e-mail prefix for accounts without one), email |
| `tombstones` | `user_id` | accounts being deleted; requests from them are rejected |
| `households` | `id` uuid | name, created_at |
| `memberships` | (`household_id`, `user_id`) | role `owner`/`member`; at most one owner per household; a user with memberships can't be deleted |
| `invite_codes` | `code_hash` | household, `expires_at` (48 h), `used_at`; only the hash of the code is stored |
| `join_attempts` | `id` | failed joins per user, for the rate limit |
| `receipts` | `id` uuid | uploaded_by, status `uploaded`/`done`/`failed`/`duplicate`, content_type (as uploaded; empty before 2026-12-06), file_hash, store, purchase_date, total_rappen, created_at, processed_at; `file_hash` unique per household except for duplicates and failed receipts. The S3 key is derived from household and receipt id; the raw Textract result stays in S3 |
| `receipt_items` | (`receipt_id`, `position`) | name, quantity, unit and line amount, category (required) |
| `categories`, `category_rules` | `id` | fixed category list and keyword rules, seeded by migrations; `Sonstiges` for items no rule matches and the decision model can't place |
| `schema_migrations` | `version` | applied migration files |

Deleting a household cascades to memberships, invite codes and receipts; deleting a receipt cascades to its items. Deleting a user sets `receipts.uploaded_by` to NULL and removes their join attempts; their memberships have to be gone first. Monthly totals are computed with `GROUP BY` at query time, nothing is pre-aggregated.

Every Lambda in the VPC holds one database connection per container, so the sum of their reserved concurrency must stay below the instance's 79 connections: 66 on dev and prod (`template.yaml`, comment above `HouseholdsFunction`).

## Security

- API Gateway checks the Cognito JWT on every route except CORS preflight.
- Every Lambda additionally checks household membership in the database (`require_membership`), so leaving a household takes effect immediately.
- Non-members get 404, not 403, so household ids can't be probed.
- Receipts live in a private, encrypted bucket and are reachable only via short-lived presigned URLs. The bucket policy denies plain HTTP.
- CORS (API Gateway, the Lambdas' own headers via `ALLOWED_ORIGIN`, the receipts bucket) allows only the app's origin: the Amplify URL on prod, `http://localhost:5173` on dev stacks.
- The web app is served over HTTPS from Amplify's own storage, so no bucket is public; HTTP redirects to HTTPS.
- Cognito needs no app URLs: the frontend signs in with SRP through Amplify, not the hosted UI, so there are no callback or logout URLs to register.
- The database is private (no public access), encrypted, in the default VPC, and accepts port 5432 only from the Lambda security group. Connections use TLS with certificate verification.
- API and worker Lambdas connect as `bonbon_app` (data only, no schema changes); only the migration Lambda has the master user. The tests connect the same way, so the grants are tested.
- Learner Lab limitation: all functions share the `LabRole`, so per-function least-privilege IAM isn't possible.
- Learner Lab limitation: database passwords are passed to the VPC Lambdas as environment variables and are visible in their configuration, because Secrets Manager isn't reachable from the VPC without paid endpoints ([0007](decisions/0007-worker-split-and-db-credentials.md)).

## Environments

| Stack | Account | Deployed by | How |
|---|---|---|---|
| `bonbon-dev` | each person's own Learner Lab | that person | `mise run dev` / `mise run stack:up` |
| `bonbon-prod` | @timonrieger's Learner Lab | @timonrieger | `mise run deploy:prod`, then `mise run deploy:web` (frontend to Amplify Hosting), from `main` |

See [0004](decisions/0004-per-person-cloud-dev-stacks.md) and [0009](decisions/0009-manual-deploys.md).

## Known limitations

What we know is weaker than it should be, and why it stays that way for this project.

| Limitation | Effect | Production path |
|---|---|---|
| One `db.t4g.micro`, Single-AZ, at most 79 connections | A database outage or maintenance window takes the API and the result worker down; VPC Lambda concurrency is capped by the connection budget | Multi-AZ, RDS Proxy ([0006](decisions/0006-postgresql-on-rds.md)) |
| Quality goals measured with the Textract mock | Normal load met the 10 s target and a spike of 200 uploads was processed in time, but real Textract quotas and throttling were never exercised | Repeat the spike with real Textract |
| Lambda logs are kept forever | No retention is set: Lambda creates `/aws/lambda/<function>` on first use, and declaring those log groups in the template now would clash with the ones that already exist | Declare the log groups with a retention from the first deploy |
| Categorization files 81.3 % of items right on unseen receipts, measured on only 123 items ([benchmark](benchmark/results.md)) | About one item in five needs a manual correction; the interval is ±7–13 points | A larger labelled test set; members' corrections as new labels |
| One `LabRole` for every function; database passwords in Lambda environment variables | No least privilege per function (see [Security](#security)) | Own IAM role per function; Secrets Manager through an interface endpoint |
| A Learner Lab session lasts about 4 hours | When it ends, the API answers `500` without Lambda logs, and a new session leaves the worker triggers off until `stack:workers` or a deploy ([deploy guide](guides/deploy.md)) | A regular AWS account |

## Deviations from the proposal

The proposal was written before we knew what the Learner Lab allows. Every change is listed here with its reason.

| Proposal | Built | Why |
|---|---|---|
| DynamoDB single table, Streams pre-aggregate monthly totals, TTL expires invites | RDS PostgreSQL, totals with `GROUP BY` at query time, invites carry `expires_at` | Households, members, receipts and items are relational; queries replace the aggregation pipeline ([0006](decisions/0006-postgresql-on-rds.md), supersedes [0002](decisions/0002-dynamodb-single-table.md)) |
| Fully serverless, scales automatically | One `db.t4g.micro` instance, Single-AZ, connection budget per Lambda | Consequence of RDS; Multi-AZ, read replicas and RDS Proxy are the production path ([0006](decisions/0006-postgresql-on-rds.md)) |
| One worker Lambda | Two stages: ProcessReceipt outside the VPC, ProcessResult inside | The VPC has no internet access, Textract needs it, the database needs the VPC ([0007](decisions/0007-worker-split-and-db-credentials.md)) |
| Idempotency via status `hochgeladen → in Bearbeitung` | One transaction guarded by `status = 'uploaded'`; no `processing` status | Simpler and equally safe against duplicate deliveries (migration 0005) |
| Frontend on S3 + CloudFront | Amplify Hosting | CloudFront is blocked in the Learner Lab ([0008](decisions/0008-frontend-on-amplify-hosting.md)) |
| GitHub Actions deploys automatically | CI runs checks only; deploys are manual | Keyless deploys (OIDC) need IAM, and Learner Lab keys expire after about 4 hours ([0009](decisions/0009-manual-deploys.md)) |
| SNS e-mail when a receipt is done (Cognito trigger subscribes the user) | Status in the app only | Kann-Kriterium 2 of the proposal applied. The proposal already made the app status the primary channel and e-mail a supplement, because SNS can't customize sender, language or footer |
| Re-login before deleting the account | Confirmation checkbox in the dialog | Amplify v6 rejects `signIn()` while a session is active (`UserAlreadyAuthenticatedException`), and `DELETE /users/me` is authorized by the existing ID token anyway, so the checkbox is the intent check. The account is locked immediately either way ([features/05](features/05-account-deletion.md)) |
| Single-page PDFs only, checked at upload | Page count checked in the browser; a PDF Textract can't read ends as `failed` | AnalyzeExpense rejects multi-page PDFs itself, so the backend needs no PDF parser |
| External AI API as fallback for extraction and categorization | Textract for extraction; keyword rules plus a decision model for categories, which also overrides a keyword when confident | Keywords alone filed 56.9 % of unseen items; the benchmark chose the combination ([0011](decisions/0011-decision-model-for-categories.md)) |
| Load test with a Textract mock mode | Measured with the mock, then mock and runners removed (2026-12-05) | Results kept in [guides/e2e-load-test-results.md](guides/e2e-load-test-results.md) |
| (not in the proposal) | Secrets Manager, VPC security groups, S3 gateway endpoint | Needed for RDS inside the default VPC |
| Optional extensions (export, budget warning, monthly report, price history, questions, recipes) | Not built | Planned only after the MVP; no time left |
