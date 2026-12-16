# HTTP API

The single source for the DocMasker HTTP contract. Implementation:
`back/src/main.py` (app + `GET /health`), `back/src/masking/router.py` (sync
mask/unmask), `back/src/jobs/api.py` (`/api/jobs/*`), `back/src/masking/schemas.py`
and `back/src/jobs/schemas.py` (Pydantic models). All `/api/*` routes are
mounted under one `APIRouter(prefix="/api")` (`back/src/api.py`).

The **browser never calls the backend directly**: `front/src/app/api/*/route.ts`
proxies each path server-side to `BACKEND_INTERNAL_URL`. CORS is enabled on the
backend only for direct dev access (curl/tools); there is no browser CORS hop.

Interactive OpenAPI docs: `/docs`, `/redoc`, `/openapi.json` (FastAPI defaults).
Generating client types from that schema is a deferred item (`TODO.md`, §8.2), so
the shapes below are currently duplicated by hand in `front/src/shared/api/`.

## Conventions

| Item | Rule |
|---|---|
| Content types | JSON bodies for text endpoints; `multipart/form-data` for file endpoints; `application/zip` for all file responses |
| Filenames | RFC 5987 `Content-Disposition`: ASCII fallback + `filename*=UTF-8''…` for Cyrillic names |
| Errors | one stable envelope (below): Russian user-facing `detail` + machine `code` + `request_id` |
| PII | Raw entity values/offsets never leave the API in JSON (`stats` is aggregate-only); keys files are the only carrier of originals. Error bodies never contain tracebacks, paths, DB messages, submitted PII or keys |
| Caching | `/api/jobs/{id}/result` sends `Cache-Control: no-store`; proxies use `cache: "no-store"` |

### Stable error contract (Phase 6, §8.1)

Every error response (validation, domain, not-found, conflict, queue-full,
storage and unexpected 500) has the same shape and carries an `X-Request-ID`
header with the same value:

```json
{
  "code": "invalid_keys",
  "detail": "Файл ключей не является корректным YAML.",
  "request_id": "3f9a…"
}
```

`code` is stable and machine-readable (`empty_text`, `text_too_large`,
`invalid_keys`, `invalid_extension`, `invalid_package`, `encrypted_package`,
`zip_bomb`, `unsafe_xml`, `executor_busy`, `queue_full`, `result_not_ready`,
`result_expired`, `job_not_found`, `validation_error`, `bad_request`,
`not_found`, `conflict`, `payload_too_large`, `unsupported_media_type`,
`unprocessable`, `internal_error`). `detail` stays Russian. Handler is
`back/src/errors.py::install_error_handlers`; it logs only exception *types*,
never messages. The Next proxies forward `X-Request-ID` verbatim.

### Status codes

| Code | Meaning | Where |
|---|---|---|
| `200` | success | all |
| `202` | accepted as a durable job (`JobAccepted`) | oversized sync input, `POST /api/jobs`, async XLSX review |
| `204` | cancelled | `DELETE /api/jobs/{id}` |
| `400` | malformed JSON body / Pydantic validation | any JSON endpoint (FastAPI default) |
| `404` | unknown job id or expired result artifact | `/api/jobs/{id}`, `/result` |
| `409` | job not ready yet | `/api/jobs/{id}/result` |
| `413` | text/keys over `MAX_TEXT_CHARS`/`MAX_KEYS_CHARS`, or upload size/entry/zip-bomb limits | text + file endpoints |
| `415` | malformed / non-Word / encrypted OPC-ZIP package | file endpoints |
| `422` | empty text, invalid keys YAML, unknown profile, wrong file extension | text + file endpoints |
| `429` | bounded sync executor or job queue full | sync endpoints, `POST /api/jobs` |

DOCX uploads are validated as OPC/ZIP packages (`docx_validation.py`): entry
count, uncompressed size, compression ratio (zip-bomb), encryption. Limits come
from `.env` (`UPLOAD_MAX_MB`, `MAX_TEXT_CHARS`, `MAX_KEYS_CHARS`). The frontend
is **not** a trust boundary — the backend enforces everything.

## `GET /health`

Liveness probe used by the Docker healthcheck. `{"status": "ok"}`, always 200
after application startup. Before listening, the API constructs and warms one
thread-local detector in each bounded CPU-pool thread using a fixed synthetic
sample. Carries `X-Request-ID`.

## `GET /ready` (Phase 6, §10)

Readiness probe: verifies the PostgreSQL substrate (and that the immutable
masking config is loaded). `200 {"status": "ready", "labels": 6}` or
`503 {"status": "not_ready", "reason": "Хранилище заданий недоступно."}`.
A DB failure logs only the exception type — no DSN, path, PII or keys. The
full readiness/liveness rollout (compose/CI healthchecks, front readiness)
remains part of the deferred observability stage.

## `GET /metrics` (Phase 6, §10)

Coarse counters only, never PII/keys/job ids/cache keys:

```json
{"active_jobs": 0, "cache": {"hits": 3, "misses": 1, "writes": 1, "failures": 0, "evictions": 0}}
```

A PostgreSQL outage degrades to `active_jobs: null` instead of a 500; a cache
outage yields zeroed cache counters. Full metrics/latency/structured logs remain
deferred (TODO stage 6).

## Internal Telegram approval bridge

These FastAPI endpoints are called only by the Next.js server over the private
Compose network. They require `X-DocMasker-Auth-Bridge`; there is no public
browser proxy for them.

- `POST /api/auth/access` accepts `telegram_id` and returns `status` (`pending`,
  `approved` or `rejected`), an opaque `request_id`, and `notify`. The first
  request creates a pending account; subsequent OIDC logins reuse the state.
- `POST /api/auth/decision` accepts `request_id`, `action` (`approve` or
  `reject`) and the callback sender's `admin_id`. The backend checks the admin
  ID against `TELEGRAM_ADMIN_ID` before changing the account state.

The bridge secret and Bot API token are server-only. Never expose these
endpoints or secrets to client JavaScript.

## `POST /api/exceptions/proposals`

Authenticated same-origin frontend route for an operator to ask the
administrator to add an organization-name rule. Only `organization` is
accepted, to keep personal identifiers out of global exceptions. The operator
chooses `always_mask` or `never_mask`, enters a short reason, and explicitly
confirms that the selected fragment will be sent. The request contains only:

```json
{
  "value": "АО Пример",
  "label": "organization",
  "policy": "always_mask",
  "reason": "Это наименование организации"
}
```

The request is not stored in the application database, files or logs. The
selected value, type and reason are sent to the configured administrator in a
plain Telegram bot message and, when SMTP is configured, an email. The source
document, filename and surrounding text are never included. Requests require a
valid application session and the configured application `Origin`, accept at
most 4 KiB, and are rate-limited per session in the running frontend process.
The server returns whether Telegram and email notifications were delivered.

This route does not edit masking configuration. The administrator reviews the
message and, if approved, manually updates private `exceptions.yaml`, validates
the config, and restarts the service. Rejection requires no configuration
change. The new rule is active only after that restart.

With the explicit private-deployment flag `AUTH_ACCESS_MODE=temporary`, the
Next.js-only `POST /api/auth/temporary` admits an anonymous test visitor. It
requires `Origin` to equal `AUTH_APP_ORIGIN`, sets a signed HttpOnly SameSite=Lax
cookie and returns 303 to that public origin. It performs no Telegram call,
identity lookup or approval request. Outside temporary mode it returns 404;
foreign origins receive 403. Restoring Telegram mode invalidates temporary
visitor cookies. Logout always returns to the configured public welcome URL.

## Proxy timeout policy (canonical: `front/src/shared/api/timeouts.ts`)

| Route class | Timeout | Where |
|---|---|---|
| short JSON `/api/mask`, `/api/unmask`, `/api/labels` | 15 s | `JSON_TIMEOUT_MS` |
| job submit / status / cancel | 15 s | `JOB_TIMEOUT_MS` |
| multipart upload forwarding | 120 s | `UPLOAD_TIMEOUT_MS` |
| result download/streaming | 300 s | `RESULT_TIMEOUT_MS` |
| overall client job wait (workflow, not a request) | 20 min | `JOB_WAIT_TIMEOUT_MS` |

The global undici dispatcher is a finite outer bound only
(`headersTimeout: 60 s`, `bodyTimeout: 600 s`; never `0`/unbounded). Per-route
`AbortSignal.timeout` is combined with the incoming request's abort signal
(`AbortSignal.any`), so an aborted client upload does not leave a staged
artifact. `timeoutForRoute()` is unit-tested. Large operations become durable
jobs (202) instead of holding one HTTP request open.

### Streaming / buffering (Phase 6, §8.5/§10)

- Next file proxies forward the original multipart stream unchanged
  (`Content-Type` + boundary preserved, `duplex: "half"`), without
  `request.formData()` and a rebuilt `FormData`.
- Backend job submit streams the upload in 64 KiB chunks into a private temp
  file with a **real byte counter** (Content-Length is never trusted), validates
  the OPC package **from the staged path**, then streams it into the artifact
  spool with `ArtifactStore.copy_from`. Cleanup is exception/abort-safe.
- `/api/jobs/{id}/result` returns `FileResponse` (streams from disk); no
  `Path.read_bytes()` of a large ZIP. Sync file endpoints still build the small
  ZIP in memory because the OPC transformer needs the whole package — that
  part-level DOM memory is documented, not claimed as streaming.
- All DB/Valkey/ZIP/XML/filesystem calls in async routes run through
  `run_blocking` (separate bounded IO pool) or `run_cpu` (bounded CPU pool);
  the paragraph-count heuristic uses an incremental `lxml.iterparse` over
  `ZipExtFile` instead of reading the whole `word/document.xml`.

## `GET /api/labels`

The single canonical label catalogue (Phase 4). Read-only; loaded from
`back/config/masking/labels.yaml`, no `order` field (the sequence defines
keys-section order). Response (`LabelsResponse`):

```json
{
  "schema_version": 1,
  "labels": [
    {"id": "person", "title": "Физлица"},
    {"id": "phone", "title": "Номера телефонов"}
  ]
}
```

`GET /api/profiles` and `profile_id` were removed; setting `MASK_LABELS` in the
environment still fails backend startup. The frontend consumes a generated
copy of this catalogue (`gen:labels`, CI freshness check).

## `POST /api/mask`

Body (`MaskRequest`): `{"text": "..."}`. Response (`MaskResponse`, 200):

```json
{
  "text": "…[PERSON_1]…",
  "stats": {
    "total": 2,
    "occurrences_by_label": {"person": 1, "phone": 1},
    "unique_by_label": {"person": 1, "phone": 1}
  },
  "keys": "Профиль: russian-default\n…"
}
```

- Every entity becomes a numbered `[LABEL_N]`; the same exact string repeated
  reuses one number and one key. Numbers are allocated left-to-right before the
  back-to-front rewrite, so they follow document order.
- `stats` is **aggregates only** — no raw values/offsets (F-09).
- `keys` is a YAML v2 string (empty when nothing was masked). See
  `docs/MASKING_CONFIGURATION.md`.
- Empty/whitespace text → 422; over `MAX_TEXT_CHARS` → 413; unknown profile →
  422. Over `SYNC_MAX_TEXT_CHARS` → `202 + JobAccepted` (below).

## `POST /api/unmask`

Body (`UnmaskRequest`): `{"text": "<masked>", "keys": "<YAML>"}`.
Response (`UnmaskResponse`, 200): `{"text": "<restored>"}`.

Restoration is a plain placeholder→value `str.replace` per `[LABEL_N]`
(self-delimiting, order-independent). Unknown placeholders stay as-is. Keys are
validated by `validate_keys_yaml` first (see `docs/MASKING_CONFIGURATION.md`): invalid →
422 with a Russian `detail`. Oversized text/keys → 413. Over
`SYNC_MAX_TEXT_CHARS` → `202 + JobAccepted`.

## `POST /api/mask-file`

Multipart: `file` (`.docx` or `.xlsx`). Response is a **flat ZIP** (200,
`application/zip`, `Content-Disposition: attachment`, `Cache-Control: no-store`)
— not a bare document. DOCX uses the same entries for sync and job paths (§7);
XLSX currently uses the synchronous path:

| Entry | Content |
|---|---|
| `<base> (замаскированный).docx` or `.xlsx` | masked document or workbook |
| `<base> (ключи демаскировки).yaml` | demasking keys |
| `manifest.json` | versioned result manifest (statistics, coverage, versions) |

There are **no semantic `X-Masked-*` / `X-Docx-*` headers**: all metadata
lives in `manifest.json`. The frontend requires and validates the manifest.
Genuinely unprocessable content (embedded OLE/binary objects, unsafe XML) is a
strict 422 — no best-effort warning. Unsupported/empty files → 422;
malformed/oversized/encrypted DOCX → 415/413. Over `SYNC_MAX_DOCX_BYTES` or
`SYNC_MAX_DOCX_PARAGRAPHS` → `202 + JobAccepted`.

## `POST /api/unmask-file`

Multipart: `file` (masked `.docx` or `.xlsx`) + `keys` (YAML as a form field). Response is
a **flat ZIP** (200, `application/zip`, `Cache-Control: no-store`):

| Entry | Content |
|---|---|
| `<base> (демаскированный).docx` or `.xlsx` | restored document or workbook |
| `manifest.json` | versioned manifest with `statistics.unused_keys` |

The `<base>` has an optional ` (замаскированный)` suffix stripped so names don't
double up. PII values never ride in headers (`X-Unused-Keys` was removed in
F-05). Invalid keys → 422; file validation → 415/413 as above. Over the sync
thresholds → `202 + JobAccepted`.

## DOCX review workflow

Review is a compatible two-step addition to the existing file API. The browser
keeps decisions in page state until export. The source document is uploaded once
to the private `jobs-data/review-sessions/` spool; subsequent review, search,
manual-selection, preview and export calls refer to its opaque `session_id`
instead of retransmitting the file. Session files use `JOBS_TTL_SECONDS` as an
idle TTL, refreshed by each access, and the worker removes expired files during
its regular sweep. The normal direct-file API remains available for compatible
clients. Review decisions remain client-side and are not persisted as session
data.

### `POST /api/review-session`

Multipart: `file` (`.docx` or `.xlsx`). The upload is streamed with the regular
size limit, validated, and moved atomically into the private session spool.
Returns `{session_id}` with a random UUIDv4; the original filename and document
contents are not stored in PostgreSQL, Valkey or logs. The session expires after
the configured inactivity TTL (`JOBS_TTL_SECONDS`, default 3600 seconds).

### `POST /api/review-file`

Multipart: either `file` (`.docx`) or an existing `session_id`, plus optional
`filename` (used only to name the result) and `include_amounts` (`false` by
default).
Returns a JSON array of real detector proposals, each with a stable source
locator (`part`, `container_index`, `paragraph_index`, exact container text,
and text-node ranges), label, candidate text, and offsets within that
structural container. Detector-generated SNILS proposals include
`checksum_valid` (boolean); proposals for other labels return null. This check
validates only the control number and does not confirm issuance; it never
affects whether the candidate is masked. These values are returned only to the
reviewer for the uploaded document; they are not logged. Structural
coordinates are rechecked against the original upload at apply time. Passport
proposals also include `context_found`, indicating whether passport-related
words occur within 60 characters; it is a deterministic context hint, not a
probability, and does not change masking. Above `SYNC_MAX_DOCX_BYTES` or
`SYNC_MAX_DOCX_PARAGRAPHS`, the endpoint returns the standard `JobAccepted`
response. Poll `status_url`; on success, `result_url` is the standard job ZIP
containing `review.json` with the proposal array. Failed, cancelled and
expired jobs use the normal safe job status contract. Bank-detail proposals
expose `detail_kind` (`БИК`, `КПП`, `Счёт`, `Карта` or `ИНН`) and only match a
number with its corresponding nearby label; the subtype is informational and
does not represent a confidence score.
When `include_amounts=true`, proposals may include `mask_ranges` (the exact
numeric slices within the displayed source span) and `money_reason`,
`money_role`, `money_status`, `money_currency`, `money_canonical`, and
`money_warning`. These are deterministic explanations and review warnings,
not confidence scores. A numeral with its matching parenthetical Russian
wording is one proposal with multiple `mask_ranges`; accepting it replaces
both amount values while keeping currency words and punctuation. Mismatches
remain separate proposals with a warning. Table and explicit VAT-relation
warnings describe possible formula reconstruction; they do not infer a rate
or calculate a replacement amount.
Review proposals also include `dictionary_match`: `true` when the detected span
contains a configured `always_mask` literal of the same type. The UI uses this
boolean for a separate highlight and an aggregate per-document count. It is not
a confidence score and does not change masking decisions; configured values
remain private and are never returned by the API.
Above `SYNC_MAX_DOCX_BYTES` or `SYNC_MAX_DOCX_PARAGRAPHS`, the UI polls the
standard job status and displays indeterminate preparation followed by progress
through the main-document paragraphs. Progress describes work completed, not
an ETA. Step 2 opens only after the completed `review.json` has been fetched and
parsed. Smaller documents keep the synchronous response; their UI shows an
indeterminate preparation indicator while that request is in flight.

### `POST /api/review-selection`

Multipart: either `session_id` or the legacy unchanged `file`, selected `text`, its exact paragraph
`container_text`, zero-based `start`/`end` offsets, and a canonical `label`.
Used when an operator selects text that the detector missed and chooses a type
from the preview's context menu. The backend returns a normal review proposal
only if the selected substring matches exactly one editable OOXML paragraph;
ambiguous or stale selections fail with 422. Optional `part` and `container_index`
bind a known source locator, which must also match the complete original
paragraph text. Manual amount acceptance may refresh canonical/currency/role
metadata from a unique supported amount inside the selected span, without
restoring automatic mask ranges. The result carries the same
structural and text-node locator as detector proposals, so apply-time
validation remains identical.

### `POST /api/review-search`

Multipart: either `session_id` or the legacy unchanged `file`, a non-empty `text` query (up to 200
characters), and a canonical `label`. Searches every editable OOXML text
container case-insensitively and returns one normal review proposal per
non-overlapping occurrence, preserving original casing and exact structural
and text-node positions. The operator chooses and confirms the type in the UI,
then may add all returned matches as accepted review decisions; normal
`/api/apply-review` validation and DOCX export still apply. Queries producing
more than 10,000 occurrences fail with 422 and require refinement. Search terms
and matched document text are never logged.

### `POST /api/apply-review`

Multipart: either `session_id` or the legacy unchanged original `file`,
`decisions` as a JSON form field, and optional `filename` for the output name
(`id`, `part`, `container_index`, `label`, `text`, `start`, `end`, `accepted`,
optional `mask_ranges`, `review_kind: automatic | manual`).
Only accepted ranges are rewritten. The server verifies each accepted span
against the source text and rejects mismatched or overlapping decisions.
For `review_kind=automatic`, recompute the original money proposal once per
container and require the complete exact `mask_ranges` set. Empty, shortened,
modified or overlapping sets fail. For `review_kind=manual`, validate the exact
whole source span without requiring detector recognition; stale automatic
ranges are forbidden. Legacy decisions without the field keep their full-span
behavior when no range set is supplied. Every rewritten result container must
exactly equal the validated replacement plan after serialization, rather than
merely having fewer occurrences of the source value. Equal rejected copies can
remain. All API offsets use original Unicode code points; no source text is
normalized to calculate them. See [DOCX money review](DOCX_MONEY_REVIEW.md) for
selection, warnings, coverage and regressions. The
response is the existing flat mask ZIP (masked DOCX, compatible keys YAML,
manifest), so the current demasking endpoint and old result clients continue
to work. Above the sync thresholds, it returns `JobAccepted`; the worker
produces the same flat ZIP result. The export path removes tracked
deletions/changes and comment parts, and clears document-property XML values
before returning the package.

## XLSX review workflow

For interactive review, the browser creates a shared `review-session` once and
the following preview, detection, manual-cell selection, masked-preview and
export calls send its `session_id`. Each endpoint still accepts `file` for
legacy callers. This keeps repeated XLSX operations small while the original
workbook remains in the same private TTL spool described above.

`POST /api/preview-xlsx` accepts multipart `file` (`.xlsx`) and returns
`{sheets}` for the initial review screen without running sensitive-data
detection. It uses the same bounded preview window as review (first 12 rows and
8 columns), returns real cell coordinates and values, sets `Cache-Control: no-store`,
and enforces the upload-size limit. The endpoint exists so the
operator can inspect the workbook before starting detection.
With optional `sheet`, `row`, and `column` form fields it instead returns
`{selected_cell: {sheet, row, column, value, editable}}`. This is the canonical
cell text for selecting a word, including cells outside the bounded preview;
formulas, empty cells and other non-editable values return `editable: false`.

`POST /api/review-xlsx` accepts multipart `file` (`.xlsx`) and returns
`{proposals, sheets}`. Each proposal has an `id`, `sheet`, `cell`, one-based
`row` and `column`, a boolean `assigned`, original `value`, detected `text`,
`label`, `detail_kind` (the bank detail subtype such
as `ИНН`, or null), cell-local `start`/`end`, and initial `decision: "pending"`.
Each proposal also includes `dictionary_match`, a boolean indicating a
same-type match against the private `always_mask` dictionary.
Each sheet has `name`, `row_count`, `column_count`
and `cells[]` with real `coordinate`, `row`, `column` and display `value`.
The UI treats identical original text with the same label as one review
decision across every worksheet, including hidden sheets. Accept/reject applies
to the whole group, and accepted cards collapse into the existing stack. It
shows the occurrence count; different text values or labels stay separate.
The preview includes the first 12 rows and 8 columns plus neighboring cells
around every finding; this bounded cell data supports review metadata and
navigation. The full workbook display is rendered in the browser by
`@silurus/ooxml/xlsx` from the workbook file, not reconstructed from this JSON.
The response contains original cell values and must not be logged or cached.

For long workbooks, send optional multipart `async_review=true`. The endpoint
then preserves its default synchronous contract for other callers, but returns
`202 JobAccepted`; poll its `status_url` and fetch the result when it succeeds.
The job result ZIP contains `review.json` with the same `{proposals, sheets}`
shape. During openpyxl workbook loading the status is indeterminate; detection
progress follows processed worksheet rows, then advances while the proposal
preview is assembled. This is a work-progress indicator, not an estimate of
remaining time. The review UI opens step 2 only after it has fetched and parsed
the completed result.

The optional multipart `assignments` field is a JSON array of
`{sheet, axis, index, label}`. `axis` is `row` or `column`, `index` is one-based
and `label` comes from `/api/labels`. The server verifies the target and applies
it to eligible cells on that sheet, including cells outside the preview. At an
intersection the last assignment wins. A manual proposal replaces the
automatic spans in its cell. Recognized headings, Excel table headings, empty
cells, formulas, errors, booleans and dates are skipped. Manual assignments
can also mask supported numeric cells, including decimals. The UI accepts a new
assignment when the operator selects a type; each cell can still be rejected.

The same array also accepts explicit rectangles
`{sheet, axis: "range", top, left, bottom, right, label}` (one-based inclusive
coordinates, at most 10,000 cells) and exact fragments
`{sheet, axis: "text", row, column, start, end, value, label}`. Text offsets count
Unicode code points; `value` must equal the canonical cell value returned by
`/api/preview-xlsx`. The backend validates bounds and source text again for
review, preview and export. A rectangle assigns eligible populated cells;
empty cells, recognized headings, formulas and dates remain unchanged. Text
selections replace overlapping detections and preserve non-overlapping ones.
Assignments apply in order; a later whole-cell assignment supersedes earlier
text selections, and a later text selection replaces an overlapping whole-cell
proposal. The operator deliberately chooses the label; it is never guessed.

`POST /api/search-xlsx` accepts either the existing `session_id` or legacy
`file`, plus a non-empty `text` query (up to 200 characters). It searches
editable text and supported numeric cells case-insensitively across all
worksheets, including hidden ones, and returns each occurrence with its exact
worksheet, cell, value and Unicode code-point offsets. Formula cells are
skipped. More than 10,000 hits returns 422 and requires a narrower query. The
UI highlights matching cells, lets the operator navigate the results, select
the masking type, and add all matches as accepted manual proposals. Search
values are never logged; the original workbook remains in its private review
session.

`POST /api/apply-xlsx-review` accepts the unchanged original `file` and a
`decisions` JSON form field: one `{id, decision}` per proposal, where
`decision` is `accepted` or `rejected`. The server re-runs the detector on
the original workbook with the same optional `assignments`. It rejects
unknown, duplicate or unresolved IDs (422).
An optional `range: {start, end}` edits the proposal within its original cell.
Offsets count Unicode code points, with an exclusive end. The server rejects
empty, out-of-bounds or overlapping edits and reads the replacement span
directly from the original cell text. Client-supplied text, labels and legacy
top-level offsets are ignored. Only accepted spans change;
rejected values stay in their cells. The response is the standard flat ZIP
with masked XLSX, compatible YAML keys and `manifest.json`. The UI offers all
three files as separate XLSX/YAML/ZIP downloads.

With the `preview=true` form field, `/api/apply-xlsx-review` returns JSON
`{markers, keys}` with `Cache-Control: no-store`. `markers` maps proposal IDs
to the exact export placeholders. This mode also accepts pending decisions and
includes them provisionally. Rejected proposals have no marker. The preview
uses the same masking plan as export and does not create a workbook or make
pending decisions eligible for download.

`POST /api/preview-xlsx-review` accepts the original `file`, the same complete
`decisions` array, optional `assignments`, and optional `masked=true`. It
returns a temporary XLSX copy with affected cells outlined by decision state;
when `masked=true`, accepted and pending values are provisionally replaced by
their final placeholders. Rejected values remain unchanged. The copy is only
for browser display, carries no keys, is never used for download, and is sent
with `Cache-Control: no-store`. The backend reads and writes this workbook with
`openpyxl`; the frontend renders it with the `@silurus/ooxml/xlsx` viewer.

Optional `decorate=false` omits preview-only cell borders (default `true` keeps
existing clients compatible). The current UI draws exact status outlines with
the viewer's public cell-geometry API, keeps the original workbook loaded, and
requests a masked copy only when effective replacements change. Accepting a
pending proposal does not change its provisional replacement. Keys metadata is
requested separately only when opening the keys tab. Preview detections may be
reused from a bounded, process-local cache tied to the exact upload, rule
configuration, enabled labels and assignments; all decision validation still
runs. Final export always re-detects and revalidates the unchanged source.

Review and `/api/mask-file` examine text on every worksheet, including hidden
sheets. Case-insensitive column headings such as `ИНН организации`, `Номер
СНИЛС` and `Мобильный телефон` give the cells below them a field type within
each block of rows. A fully empty row ends the block. A full field match takes
the heading's type even when its digits would otherwise match another detector.
INN uses the existing `bank_details` label with `detail_kind: "ИНН"`.

`ФИО`, `Ф.И.О.` and `Фамилия, имя, отчество` identify full name fields.
Under such a column heading, each textual value containing letters is taken
as one `person` proposal, including all name parts and initials. In horizontal
forms, the heading applies to adjacent name values until the next field.
`ФИО: …` within a cell supplies the same context for the text after the colon.
Heading cells and already-masked values are not treated as new name values.
Unlabelled text still uses the general detector.

Whole numeric cells are candidates under INN, SNILS and phone headings. Their digits are
shown in the preview without scientific notation. Simple zero padding (an
Excel format made only of zeroes) is retained when matching. Automatic matching
skips unlabelled numbers, decimals, dates, booleans, formulas and formula results.
Digits already lost when Excel stored a value as a number cannot be recovered.

Export puts a text placeholder in each accepted numeric cell. The YAML sections
retain their existing shape. XLSX keys add comments that record the worksheet
index, cell coordinate and masked value for each accepted number. Unmasking uses
these annotations to restore the numeric type in the corresponding cells. With
legacy keys, or when the annotation no longer matches the cell, restoration
uses the normal text substitution. The browser viewer renders workbook styles,
formulas and supported charts from the XLSX package. Formula results are shown
only when saved in the workbook; it does not recalculate formulas.
Uploads above `UPLOAD_MAX_MB` return 413; invalid or empty books return 422.

### `manifest.json` (canonical, `schema_version: 1`)

```json
{
  "schema_version": 1,
  "operation": "mask_file",
  "status": "succeeded",
  "complete": true,
  "masking_ruleset_version": 1,
  "exception_config_digest": "...",
  "input": { "sha256": "...", "size_bytes": 12345 },
  "output": { "document_name": "...", "keys_name": "..." },
  "statistics": {
    "total_occurrences": 5,
    "occurrences_by_label": { "person": 2 },
    "unique_by_label": { "person": 1 }
  },
  "coverage": {
    "processed_parts": ["main_document", "footnotes"],
    "unprocessed_text_parts": [],
    "rejected_parts": [],
    "raster_image_ocr": "not_performed"
  },
  "cache": { "hit": false, "namespace_version": 1 }
}
```

`unmask_file` reports `statistics.unused_keys` instead of occurrence counts.
The frontend rejects a missing/malformed/wrong-version manifest with a clear
error. See `docs/DOCX_SUPPORT.md`.

## Durable jobs (`/api/jobs`, ADR-0002)

The four sync endpoints **transparently return 202** when the input exceeds the
sync thresholds (`SYNC_MAX_TEXT_CHARS=20000`, `SYNC_MAX_DOCX_BYTES=1048576`,
`SYNC_MAX_DOCX_PARAGRAPHS=200`; all configurable in `.env`). The front then
polls and downloads the result with the *same* result panes/download UX.

### `POST /api/jobs`

`multipart/form-data` (also used directly by the UI for large inputs):

| Field | Meaning |
|---|---|
| `kind` | `mask_text` \| `mask_file` \| `unmask_text` \| `unmask_file` |
| `text` | input for `*_text` kinds (UTF-8) |
| `file` | `.docx` for `*_file` kinds |
| `keys` | demasking keys YAML for `unmask_*` kinds |
| `filename` | original file name for the result archive |

Response 202 (`JobAccepted`):

```json
{
  "job_id": "<opaque uuid4>",
  "status": "queued",
  "status_url": "/api/jobs/<id>",
  "result_url": "/api/jobs/<id>/result"
}
```

Inputs are spooled to the private `jobs-data` volume under the opaque id; only
metadata goes into PostgreSQL (authoritative job state). No PII/keys in DB rows, logs or headers. Bounded
queue (`JOBS_MAX_ACTIVE`) → 429. Opaque IDs are not access credentials: each
request checks a live session and the persisted owner (`docs/SECURITY.md`).

### `GET /api/jobs/{id}`

`JobStatusResponse` (200):

```json
{
  "job_id": "…",
  "status": "staging|queued|running|cancelling|succeeded|failed|cancelled|expired",
  "phase": "queued|validation|detection|rewrite|archive|completed|cancelled",
  "progress": 0,
  "attempt": 1,
  "error_code": null,
  "cancel_requested": false,
  "created_at": 1795500000.0,
  "finished_at": null,
  "result_url": "/api/jobs/<id>/result"
}
```

`cancel_requested` is true after `DELETE` on a running job (status
`cancelling` until the worker acknowledges it at a checkpoint). For existing
job kinds, `phase`/`progress` are coarse phase indicators, not a percent-accurate
widget. `review_xlsx` reports detection progress from scanned worksheet rows;
`review_docx` reports it from main-document paragraphs. Their initial loading
and validation phases are indeterminate. Progress does not estimate remaining
time. `error_code` is a safe code — never exception
text or input values. Unknown id → 404. There is no PII in any status field.
`front/src/shared/api/jobs.ts::waitForJob` polls
`status_url` with backoff (bounded attempts, `AbortSignal`), then fetches the
result.

### `GET /api/jobs/{id}/result`

One **flat ZIP** (200, `application/zip`, `Cache-Control: no-store`):

| Job kind | Entries |
|---|---|
| `mask_text` / `unmask_text` | `result.json` — the **exact** canonical `MaskResponse` / `UnmaskResponse` (ZIP wrapping is transport only) |
| `mask_file` | masked `.docx` + keys `.yaml` + `manifest.json` (same as sync) |
| `unmask_file` | restored `.docx` + `manifest.json` (same as sync) |
| `review_xlsx` | `review.json` — same proposal and sheet metadata as synchronous review |

409 while the job is not `succeeded`; 404 for an unknown id or when the result
artifact expired (TTL `JOBS_TTL_SECONDS`). The front unpacks `result.json` via
`jobToMaskResponse`/`jobToUnmaskResponse` and the file ZIPs via
`jobBundle`/`jobRestoreBundle` (`front/src/shared/api/mask-helpers.ts`).

### `DELETE /api/jobs/{id}`

Request cancellation of a queued/running job → 204. Unknown id → 404.

## Frontend proxy contract

| Browser path | Next route | Backend path | Timeout |
|---|---|---|---|
| `/api/mask` | `app/api/mask/route.ts` | `/api/mask` | 15 s |
| `/api/mask-file` | `app/api/mask-file/route.ts` | `/api/mask-file` | 120 s (streamed upload) |
| `/api/unmask` | `app/api/unmask/route.ts` | `/api/unmask` | 15 s |
| `/api/unmask-file` | `app/api/unmask-file/route.ts` | `/api/unmask-file` | 120 s (streamed upload) |
| `/api/review-xlsx` | `app/api/review-xlsx/route.ts` | `/api/review-xlsx` | 120 s (streamed upload; async review returns 202) |
| `/api/jobs/*` | `app/api/jobs/[...path]/route.ts` | `/api/jobs/*` | 15 s submit/status/cancel, 300 s result download |
| `/api/health` | `app/api/health/route.ts` | front-local | — |

`front/src/instrumentation.ts` installs a global undici `Agent` with
`headersTimeout: 60_000` / `bodyTimeout: 600_000` as a finite outer net only.
The canonical map is `front/src/shared/api/timeouts.ts` (see the timeout table
earlier in this document); `shared/api/proxy.ts::postToBackend` combines it with
the incoming request's abort signal. Long work never depends on a held-open
HTTP connection — it goes through `/api/jobs`.

### Optional XLSX money review and export

`/api/review-xlsx` accepts `include_amounts` (boolean; default `true` for API
compatibility, explicitly `false` in the new-file UI). `false` skips monetary
analysis and returns `money_review: null`. The existing durable job stores the
flag beside assignments; old queued assignment-list payloads remain readable.
The review response adds `money_review = {source_sha256, candidates,
observations, coverage}` outside the original `proposals`.

`/api/apply-xlsx-review`, `/api/preview-xlsx-review` and
`/api/xlsx-money-impact` accept optional form field `money_review` as JSON:

```json
{"source_sha256":"<original workbook SHA-256>","decisions":[{"id":"<source-bound candidate ID>","decision":"accepted"}]}
```

The complete unique candidate ID set is required; decisions are `pending`,
`accepted` or `rejected`. Export refuses pending decisions. Text/coordinates
are recomputed from the original source, not supplied by the client. A nonempty
monetary payload requires `include_amounts=true` (export default `false`).
Money IDs or amount assignments passed through legacy `decisions`/`assignments`
remain invalid. Other entity payloads retain their existing contract.

`POST /api/xlsx-money-impact` accepts the same source session/file, legacy
review fields and typed monetary payload; it returns JSON with `status`
(`ready`/`blocked`), `cells`, `charts`, `blockers`, `copies`, `limitations`.
It returns no document or keys. Each blocker has `location`, `reason`, `action`;
copy notices identify source and target sheet/cell/range. No raw amount is
needed in this preflight response. Source-session limits are unchanged.

Preview applies only explicitly accepted money. Final apply repeats validation
and refuses stale/incomplete/conflicting or unsafe dependencies atomically
(422, standard Russian error envelope). Executor saturation returns 429;
the UI debounces preflight and retries that response within a finite bound.
The existing archive contains separate XLSX and YAML. Monetary recovery adds
only a bounded YAML comment and binds it to the exact masked file; modified
or foreign XLSX/YAML pairs return 422 on restoration.

See [XLSX money review](XLSX_MONEY_REVIEW.md) for detection fields and
[XLSX money export](XLSX_MONEY_EXPORT.md) for dependencies, coverage, recovery
and supported/refusal cases.

### `POST /api/review-xlsx-money-selection`

Uses the same `file` or private `session_id`, `assignments`, explicit
`selected_types` containing `amount`, and current `analysis_id` as XLSX review.
Multipart `selection` is JSON `{sheet, row, column, start?, end?, value?}` with
one-based coordinates. `value` is the full exact original cell text, required
for text subranges; offsets are Python code points and cannot split a grapheme.
Omitting bounds selects the whole cell. Numeric cells require the whole original
raw decimal lexeme; formula/range-owned and empty cells are rejected. Returns
one pending monetary candidate or the existing candidate for the exact range.
Invalid/stale selections return 422 with a value-free Russian message.

The `money_review` export/preview/impact JSON optionally adds `manual: [...]`
(maximum 1000 selections; omitted means empty). Candidate IDs bind source SHA,
sheet, coordinates and range. The server regenerates manual candidates from
the original and requires exactly all automatic and manual decision IDs.
Manual source text, ranges and overlaps are revalidated; no pending final
export or legacy amount assignment is accepted. These candidates use the same
atomic dependency/cache protection and separate recovery keys as detected money.

## Attribute selection before DOCX/XLSX analysis

`GET /api/review-types?format=docx|xlsx` returns `{format, labels: [{id,
title}], default_types, personal_types, limitations}` from the format policy.
See [REVIEW_TYPE_SELECTION.md](REVIEW_TYPE_SELECTION.md) for the full contract.

Review endpoints accept optional multipart `selected_types`, a JSON array of
unique supported IDs. Omission retains legacy behavior. Explicit empty,
unknown, malformed or duplicate choices return 422, never All. An explicit
selection supersedes `include_amounts`: one source of truth. DOCX analysis then
returns `{proposals, analysis}` instead of its legacy array; XLSX adds `analysis`
to its existing object. Context is `{id, source_sha256, selected_types, format}`.

Selection/search, preview, impact and apply endpoints accept the same
`selected_types` plus `analysis_id`; the server recomputes identity against the
original/configuration and XLSX assignments. Missing/stale identity or inactive
manual/export types fail atomically with 422. Legacy callers omit both fields.
Async job artifacts/fingerprints preserve omission versus explicit selection;
`review.json` has the same conditional response shape as sync analysis.

Selective output pairs have a `review-variant-v1` YAML comment and nonsecret
ZIP-comment marker. Restoration verifies the exact document/key pair before
format-specific recovery; foreign/missing/damaged keys fail 422. LF/CRLF YAML
transport is equivalent. Keep untouched downloads for restoration. Masking
sections exclude disabled/unaccepted types; the existing XLSX technical chart
recovery patch keeps its necessary original fragments without expanding its
scope and never enters the output XLSX.

## Scanned-PDF MVP (0.3.0)

The durable `review_pdf` kind and `/api/pdf-review-types`, `/api/review-pdf`, `/api/pdf-review/{id}`,
`/api/pdf-review/{id}/pages/{page}`, `/api/apply-pdf-review` contracts, limits,
region validation and raster-only output are specified in
[PDF OCR MVP](PDF_OCR_MVP.md). Irreversible PDF without YAML remains the default.
Explicit output_mode=reversible returns 202 for apply_pdf; multipart
POST /api/restore-pdf returns 202 for restore_pdf. Authorized individual
GET /api/pdf-results/{id}/pdf|keys and existing job ZIP downloads expose only
successful whole results. The separate schema, limits and error codes
pdf_invalid_keys, pdf_keys_mismatch, pdf_recovery_limit are specified in
[PDF recovery](PDF_RECOVERY.md); Office endpoints remain unchanged.
No deployment is implied by these local routes.

Editable PDF conversion uses `review_pdf_docx` in the same queue and admission
budget; `/api/pdf-to-docx` returns ordinary JobAccepted. Corrected DOCX and
text-only XLSX exports are specified in [PDF conversion](PDF_TO_DOCX_MVP.md).
The XLSX transport ZIP contains a separate source-bound pending-only handoff,
never YAML keys embedded in the workbook. Existing format review/export remains
authoritative for all masking and restoration decisions.

The local next-build `POST /api/pdf-to-docx/spelling` helper accepts strict JSON
`{text:string}` (at most 8,000 Unicode code points, 64 KiB streamed body). It is
behind the existing authenticated BFF, CPU-pool bounded, `Cache-Control:no-store`,
and uses a local fixed Hunspell dictionary. It returns advisory exact source
`[start,end)` code-point ranges, original `word`, up to three `suggestions`,
`obvious`, `reason`, counts and `limited`. The helper itself does not store or apply a response; the correction editor may
apply protected finite-rule proposals according to its explicit text mode. No mask decision is accepted. Native timeout/dictionary failures are
503 with the usual safe envelope; queue pressure remains 429. See
[OCR text review](OCR_TEXT_REVIEW.md) for protections and finite batch rules.

The same spelling helper also accepts `{texts:string[], obvious_only:true}` for
PDF → Excel page automation: 1–64 cells, at most 8,000 code points in total and
the same 64 KiB body limit. It returns `{reports:[...]}` in the exact input order,
using the same protected finite rules without a native dictionary process.
Unknown fields, oversized/empty batches and `obvious_only:false` are rejected.
No page acknowledgement, masking decision or export is accepted by this helper.

## Revocable document access (local audit change)

Every document API requires the private BFF bridge plus `X-DocMasker-Session`
(opaque server session UUID). Browser callers use only their HttpOnly session
cookie; they cannot choose an owner. POST/DELETE BFF calls require configured
Origin. Missing/expired/revoked sessions return 401; foreign/missing objects
return 404. All document/key responses are `no-store`. `GET /api/session` checks
current access for save actions without a second login. Private bridge routes
`POST /api/auth/sessions` and `/api/auth/sessions/revoke` register/revoke the JWT
jti; they are not browser document endpoints. Migration and legacy behavior:
[Security](SECURITY.md). Existing masking/key payloads are unchanged.

## Default-off confirmed Office stages

`/api/office/features` reports enabled stages and the temporary-entry synthetic
data warning. Owner-checked `/documents` accepts one admitted source and selected
types; `GET /documents/{id}` returns its revision and private review;
`PATCH /documents/{id}` saves complete decisions with revision CAS.
`POST /documents/{id}/confirm` creates the checked artifact; `/source`, `/result`,
`/keys` and `/archive` download only current authorized artifacts. `/retry`
resubmits a failed review; DELETE revokes and starts cleanup.

`/batches`, `/batches/{id}/start`, `/batches/{id}/result` use the same owner/queue
boundary. `POST /batches/{id}/package` accepts `{"documents": [id, ...]}` for
up to 20 explicitly selected, confirmed documents in the caller's batch.
It returns one ZIP with the numbered document/YAML pairs. Authenticated
`POST /restore-batch` accepts a single multipart `file` containing those
numbered pairs after client-side password handling. It returns one
`originals.zip` after all pairs verify, or a fixed error without an attachment.
Both ZIP responses use `Cache-Control: no-store`.
`/restore-original` accepts one masked result and one exact-original
capsule and returns an existing durable job with `original.<source-format>`.
All stages are unavailable by default; see [Office stages](OFFICE_STAGES.md)
for the canonical retention, crypto, error/refusal and format contract.

### Очередь рецензирования PDF

`POST /api/review-pdf` с `operator_queue=true` требует владельца и
`processing_profile`. Ответ остаётся обычным `202 JobAccepted`.
`GET /api/review-pdf` возвращает `{documents: [...]}` с `Cache-Control: no-store`
только текущему владельцу. Элемент содержит `id`, `filename`, `status`, `phase`,
`progress`, `error_code`, `expires_at` (Unix seconds) и `profile`. Имя находится
в приватном артефакте. Анализ и страницы выдаются через существующие маршруты
`/api/pdf-review/{id}` и `/api/pdf-review/{id}/pages/{page}`.
`DELETE /api/jobs/{id}` отменяет ожидающий или выполняющийся анализ. Владелец
задаётся сервером, а очередь использует действующую ёмкость на профильную линию.

### Operator queue removal

`DELETE /api/office/queue` removes the authenticated owner's complete queue
snapshot across profiles, independently of list pagination. It returns counts
`deleted`, `pending`, and `failed`; pending means cancellation/cleanup is still
finishing, and failed entries remain retryable. Office batches and their children
use the existing revocation and cancellation contracts. Other owners are excluded.
`DELETE /api/office/queue/pdf/{id}` also revokes retained rotations and exports of
that review. PDF admission and queue deletion serialize per owner on the shared spool;
a derivative cannot be admitted from a revoked review. Local pending uploads are
cleared only after the bulk request succeeds. New uploads after the snapshot form
new queue entries.
