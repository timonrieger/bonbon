# 01 Upload & asynchronous processing

**Owners:** @timonrieger (S3, bucket policies), @Dam-Mil (SQS, worker), @RR02-rr (upload UI) · **Milestone:** M2, end of SW7 (critical)

The core of the architecture: the upload ends in S3, everything after runs asynchronously through S3 → SQS → Lambda.

## Done when

- [x] Upload a photo (JPG/PNG) from the household page
- [x] Upload a single-page PDF; it reaches `done` on a dev stack and shows in the browser's PDF viewer (#59)
- [x] Frontend compresses receipt images before upload (#32). Roughly 300–500 KB is a best-effort target, and 5 MB is the strict upload limit.
- [x] Upload via presigned URL; file type (JPG, PNG, PDF) and size (max. 5 MB) are limited (`createReceipt`)
- [x] The browser rejects multi-page PDFs before a receipt is created (#59)
- [x] Processing runs S3 → SQS → Textract Lambda → results queue → database Lambda ([decisions/0007](../decisions/0007-worker-split-and-db-credentials.md)); tested end to end on a dev stack (#41, #38, #27)
- [x] Status visible in the app: «In Bearbeitung» (`uploaded`) / «Verarbeitet» (`done`) / «Fehlgeschlagen» (`failed`) / «Duplikat» (`duplicate`)
- [x] The receipt list and detail view update processing status automatically
- [x] In-app notification when a newly uploaded receipt finishes processing or fails (#31)
- [x] Failed receipts land in the dead-letter queue after 3 attempts (both queues, partial batch failures)
- [x] Worker is idempotent (one transaction from `uploaded` to the final status; a duplicate delivery changes nothing)
- [x] A receipt that fails for good is set to `failed`, not only dead-lettered (in both workers: the database worker marks it on its last attempt)
- [x] Same file uploaded twice in a household is detected via file hash → `duplicate`
- [x] Worker reserved concurrency 10; visibility timeout ≥ 6 × Lambda timeout

## Implementation status

### Frontend (`packages/web`) — @RR02-rr

**Implemented** (#16):

- `src/components/ReceiptFilePicker.tsx`: accepts JPG, PNG, and single-page PDF receipts.
  The picker shows the filename, size, PDF validation progress, and validation errors.
  - Rejects empty files and files larger than 5 MB with a human-readable error message
  - Shows selected filename and size; allows replacing or removing the file
  - Controlled: the parent passes `file` and gets `onChange(file | null)`, so it owns the selection
- `src/api/receipts.ts` exports `uploadToS3(upload: ReceiptUpload, file: File, signal: AbortSignal): Promise<void>`. It sends the prepared file to `upload.upload_url` with a plain `fetch` PUT, forwards `upload.upload_headers` verbatim, and passes the abort signal. The URL supplies authorization. A non-2xx response rejects the upload.
- `HouseholdPage.tsx` composes `ReceiptUploadSection` and `HouseholdReceiptList` and coordinates uploads with leaving the household. `useReceiptUpload` owns PDF validation, image preparation, and the authenticated `createReceipt` request followed by the direct S3 PUT. `ReceiptUploadSection` renders the picker, progress and per-receipt completion notices.
- `src/features/receipts/receiptImage.ts`: validates the original type and size, checks its signature and decodes the image with EXIF orientation. Images up to 500 KiB keep their original bytes. Larger images are candidates for JPEG conversion over a white background. Resizing retains the aspect ratio without upscaling and aims for a 2800 px long edge. The preferred short edge adapts to the original width of narrow receipts so they can still be downscaled without losing too much text detail. There are at most seven JPEG encodes, using progressively lower quality settings and at most one further resize. Encoding stops once the target size is reached (#86). The best-effort target allows larger outputs when readability needs more pixels. If re-encoding saves less than 10%, the validated original is used. The picker rejects source files over 5 MB before decoding, and the prepared image must also meet the strict 5 MB upload limit.
- The upload signs the prepared file's actual size and type. Decode or encode failures show an error before the API creates a receipt. Changing households during preparation or signing out prevents a new upload from starting. The UI shows preparation progress and reports the size reduction after upload. Leaving a household in the same session is blocked until an active upload settles. Cancelling the browser request cannot undo an upload accepted by S3.
- The authenticated API transport attaches the session's abort signal when requesting the presigned URL. The upload also uses explicit cancellation for local image preparation and the direct S3 PUT.

- The household receipt list refreshes after a successful upload. An empty cached list shows a loading indicator while it is being refreshed instead of an empty-state message. Rows with status `uploaded` display «Wird verarbeitet» instead of missing store, purchase date and total values (#86). The list and detail views share German status badges for `uploaded`, `done`, `failed` and `duplicate`.

- The open receipt list polls every 3 seconds while any receipt is awaiting processing. The open detail view polls on the same interval while its receipt is `uploaded`. Polling pauses in hidden tabs and stops when the receipt reaches a final status or the API denies access. Transient errors keep the last successful response visible and slow polling to every 15 seconds.
- The backend omits still-`uploaded` records from the list after 30 minutes. The list allows a 15-second grace period for that final refresh. Direct detail links can still return these records, so detail polling stops based on `created_at` at 30 minutes. If the list refresh immediately after upload fails, the page attempts recovery for up to one minute.
- While the household page remains open, it tracks each successful upload by receipt ID independently of the list's month filter. It polls the receipt until it reaches `done`, `failed`, or `duplicate`, or until tracking times out after 30 minutes. Each final status produces one in-app notice with a link to the receipt. Successful processing notices include the recognized store name and upload timestamp when available, allowing receipts from the same store to be distinguished by upload time (#86). Tracking resets when leaving the page or reloading.

**Browser memory:** The 5 MB file limit bounds compressed bytes. Decoding can allocate a much larger bitmap before resizing. Test long and high-resolution receipts on memory-constrained mobile devices.

**PDF support (#59, [decision](https://github.com/timonrieger/bonbon/issues/59#issuecomment-7125085501)):**
The browser reads the page count with Mozilla's `pdfjs-dist` before it creates a
receipt. pdf.js is loaded only when a PDF is selected and parses in its own
worker. The browser rejects empty, oversized, encrypted, multi-page and
unreadable files. The browser-reported MIME type of a `.pdf` file isn't checked
(systems report `application/x-pdf`, a generic type or none, #78): pdf.js reading
exactly one page is the check. Parsing is cancelled when the selection changes or the session ends.
pdf.js tolerates damaged files and trusts the page tree's `/Count`, so this is a
best-effort check, not a conformance or safety check. A PDF that gets through
and that Textract rejects ends up `failed` through the existing worker
handling.

PDFs are uploaded unchanged as `application/pdf`, without image compression,
conversion, or page splitting. Unsupported documents reaching Textract use the
existing failure handling. The receipt stores the type it was uploaded with
(`content_type`, migration 0011; the upload URL signs exactly that type), and
`ReceiptDetail` returns it, so the detail page picks the preview without
requesting the file first (#78). The original preview is hidden by default behind
an «Originalbeleg anzeigen» toggle (#85). PDFs use the browser's native viewer,
with a new-tab link; the viewer opens only on a URL fetched since the page opened,
because a cached one may have expired and the viewer would show S3's error page.
JPG/PNG show an image that falls back to «Die Vorschau ist nicht verfügbar.» when
it doesn't load. Receipts uploaded before 2026-12-06 have no stored type and are
shown as images. Any https URL gets a preview and the «Original öffnen» link.
Presigned URLs last 5 minutes, so the open detail page refetches the receipt
every 4 minutes (paused in hidden tabs, refetched on return), which keeps the link
and a newly opened preview on a live URL; there is no manual renewal (#85). An
open PDF viewer and a loaded image keep the URL they loaded with, so a refetch
doesn't reload them. An image that failed tries again with the next URL.

### Backend / infrastructure — @timonrieger, @Dam-Mil

**Implemented**:

- S3 bucket with lifecycle rules, CORS, and object-created → SQS notification (`template.yaml`)
- Receipts queue + DLQ → `handlers/process_receipt.py`: calls Textract `AnalyzeExpense`, stores the raw JSON under `textract-results/`, sends an `ExtractedResult`/`FailedResult` on the results queue (#41)
- Results queue + DLQ → `handlers/process_result.py` in the VPC (#17, #22): reads the Textract result from S3, writes receipt and items in one transaction (`done`, `duplicate` via file hash, or `failed`), removes the `status=pending` tag. On its last attempt any error marks the receipt `failed` before the message goes to the DLQ. Both DLQs have a CloudWatch alarm. Message format in `bonbon/receipts/results.py`
- `POST /households/{id}/receipts`: inserts the receipt row and returns a presigned PUT URL (see Notes)
- `ReceiptsFunction` API reserved concurrency is 20 on dev and 10 on prod; the receipt-processing workers remain at 10.
- `GET /households/{id}/receipts` and `GET /households/{id}/receipts/{id}` read from PostgreSQL (#18)
- S3 gateway endpoint so the database Lambda reaches S3 without NAT, created only if the default VPC has none (#27)

**Load tests** (removed on 2026-12-05):

- Issue #35 added a local worker load test (`mise run load-test`, in-memory S3/SQS and a fake
  database) and an AWS E2E runner for API-to-S3 upload and receipt-status polling. Both runners
  and the Textract mock they relied on were removed after the measurements below; the
  [E2E load-test guide](../guides/e2e-load-test.md) documents how the AWS runs were done.
- AWS E2E load tests on 2026-11-27 met the Normal and Peak performance targets with the Textract
  mock enabled: Normal E2E p95 of 6.96 s, 200 confirmed uploads in 52.07 s, 200 receipts observed
  as done in 88.24 s, and Peak API p95 of 0.519 s.
- Both DLQs were empty under the tested mock conditions. Real Textract throttling remains
  unverified. See the [E2E load-test results](../guides/e2e-load-test-results.md) for the full
  results, optimization process and limitations.
- The synthetic PNGs exercise the processing path, not OCR quality.

## Verification

- A direct, unmocked AWS Textract call in `us-east-1` accepted a real single-page
  PDF through `AnalyzeExpense(Document={"Bytes": pdf})` and returned one expense
  document.
- For #59, the developer verified the full Bonbon upload on the AWS dev stack
  with real Textract. A real single-page PDF uploaded successfully, reached
  `done`, and displayed in the native receipt preview. A multi-page PDF was
  rejected with the upload button disabled. Stored S3 bytes were not independently
  compared with the original, and mobile browser rendering was not separately
  tested.
- A manual PDF browser fixture (removed on 2026-12-05) ran the
  real pdf.js parser with simulated API and S3 responses, including a
  byte-for-byte check of the simulated PDF PUT. It covered a cross-reference
  stream with a PNG predictor, trailing bytes after `%%EOF`, incremental
  updates, and multi-page, encrypted, empty, oversized and malformed files. On
  2026-11-30 all 13 groups passed in headless Chrome. Firefox and Safari were
  not rerun after the switch to pdf.js.

- On 2026-11-20, a manual test on the live `bonbon-dev` stack verified receipt upload to S3, automatic refresh of the household receipt list, asynchronous Textract processing, and automatic status polling.
- On 2026-11-30, the end-to-end test of the MVP release on `bonbon-prod` (commit `3531026`, real Textract, desktop Chrome and a phone) verified:
  - JPG uploads from desktop and phone reach «Verarbeitet» in about 6 s, with the list and status updating without a reload. Images were compressed (4.2 MB → 726 KB, above the 300–500 KB target, #86).
  - A single-page PDF reaches «Verarbeitet» and shows in the preview with «PDF öffnen». A two-page PDF is rejected with «Das PDF darf nur eine Seite enthalten.» and «Hochladen» stays disabled. PDF uploads only worked after #80.
  - The PDF preview still loads after the presigned URL expired (more than 5 minutes).
  - Uploading the same file again ends as «Duplikat».
- On 2026-12-06 (#78), the real app in headless Chrome against `bonbon-dev`, with a throwaway account deleted afterwards:
  - A single-page `.pdf` reported by the browser as `application/x-pdf` was accepted, uploaded and processed; `getReceipt` returned `content_type: application/pdf`, and the detail page showed the PDF viewer and «PDF öffnen».
  - A JPEG returned `image/jpeg` and showed a loaded image and «Original öffnen».
  - Back on the PDF after its URL had expired (5 min 10 s), the viewer opened only with a freshly signed URL, never the expired one.
  - Not covered: a receipt without a stored type (none left on dev; it takes the image path, like the JPEG), Firefox and Safari.
  - A non-receipt image ends as «Verarbeitet» with nothing extracted, not as «Fehlgeschlagen» (#84), so the `failed` path couldn't be tested from the UI.
  - Both DLQs stayed empty, the alarm `OK`, and no Lambda logged an error.
- On 2026-12-05, a scripted run through the API (`mise run stack:smoke`) on `bonbon-dev` and then on `bonbon-prod` (commit `e223486`, real Textract) verified that a JPG reaches «Verarbeitet» in about 8 s with store, date, total and all items, that the image link works, and that the same file again ends as «Duplikat». All three DLQs were empty and their alarms `OK`.
- The later completion notices (#31) were checked locally in Chromium with mocked responses for success, failure and duplicates, including month changes while processing.
- A manual image compression browser fixture (removed on 2026-12-05) checked wide, tall, narrow and small JPG/PNG files and displayed text crops at native output size. On 2026-12-02, a manual test on the AWS dev stack compressed a receipt photo from 4.0 MB to 464.2 KB and reached `done`. The store, purchase date and total were displayed. Detailed OCR accuracy and broader compression coverage were not measured.

- Manual verification for #86 on 2026-12-02 in Firefox: processing rows displayed «Wird verarbeitet», and three receipts from different stores produced distinguishable completion notices. The existing Amplify sign-up loading indicator was also observed. No custom registration logic was needed.

## Notes

- The receipt id is created when the presigned URL is issued and is part of the S3 key. `POST /households/{household_id}/receipts` returns `receipt_id`, `upload_url`, `upload_headers` and `expires_in` (300 s). The browser sends a `PUT` to `upload_url` with every header from `upload_headers` and the file as body. Type, size and tag are signed into the URL, so S3 rejects anything else.
- Every upload is tagged `status=pending` via `upload_headers`. The database worker removes the tag once the receipt has a final status (`done`, `duplicate` or `failed`), otherwise the lifecycle rule deletes the file after 7 days. A failed or duplicate receipt keeps its file too, so the app can still show it.
- S3 lifecycle: Glacier Instant Retrieval after 30 days, delete never-processed uploads (tag `status=pending`) after 7 days, delete raw Textract results (`textract-results/`) after 30 days, abort incomplete multipart uploads after 1 day.
- The worker sets `duplicate` only for the same file hash in the household. A failed receipt doesn't count: uploading the same file again processes it normally. Same store, date and total is not a duplicate; the receipt stays `done` (see [03](03-dashboard.md#rules)).
