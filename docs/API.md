# HTTP API

The single source for the DocMasker HTTP contract. Implementation:
`back/src/main.py` (app + `GET /health`), `back/src/masking/router.py` (sync
mask/unmask), `back/src/jobs/api.py` (`/api/jobs/*`), `back/src/masking/schemas.py`
and `back/src/jobs/schemas.py` (Pydantic models), `back/src/errors.py` (sanitized
error envelope), `back/src/openapi_export.py` (deterministic schema export).
All `/api/*` routes are mounted under one `APIRouter(prefix="/api")`
(`back/src/api.py`). Sync file-result ZIP/header serialization (the
`Content-Disposition`/`Content-Type` headers and the packed cache value) lives
in `back/src/masking/file_result_cache.py` and is re-exported by `router.py`;
the HTTP routes and cache access stay in `router.py`.

The **browser never calls the backend directly**: `front/src/app/api/*/route.ts`
proxies each data path server-side to `BACKEND_INTERNAL_URL`. All `/api/*`
routes require a signed identity from the Next proxy. CORS allows only the
canonical `AUTH_APP_ORIGIN`; there is no browser CORS hop. OIDC setup and the
local Keycloak realm are documented in `docs/KEYCLOAK.md`.

Interactive OpenAPI docs: `/docs`, `/redoc`, `/openapi.json` (FastAPI defaults).
The schema is an **explicit contract**: response models and status codes are
declared per route instead of inferred, binary responses are `application/zip`
with `{"type": "string", "format": "binary"}`, and every `/api/*` error is the
sanitized `ApiErrorResponse` envelope. Compile-time HTTP DTOs are generated from
it into `front/src/shared/api/generated/openapi.d.ts`; see §"OpenAPI contract"
below. Generated types provide **no runtime validation**.

## Conventions

| Item | Rule |
|---|---|
| Content types | JSON bodies for text endpoints; `multipart/form-data` for file endpoints; `application/zip` for all file responses |
| Filenames | RFC 5987 `Content-Disposition`: ASCII fallback + `filename*=UTF-8''…` for Cyrillic names |
| Errors | one stable envelope (below): Russian user-facing `detail` + machine `code` + `request_id` |
| PII | `stats` is aggregate-only; owner-scoped reviews intentionally return fragments, OCR and coordinates. Error bodies never contain tracebacks, paths, DB messages, submitted PII or keys |
| Authentication | Required Keycloak session; the Next proxy signs identity headers, and FastAPI verifies them. Job status/result/cancel use the authenticated user's OIDC `sub`; profile theme uses the same identity (`docs/KEYCLOAK.md`) |
| Caching | Every `/api/*` response sends `Cache-Control: no-store` and `Pragma: no-cache` (ASGI middleware); per-route `Content-Disposition`/`Content-Type` are preserved. Proxies use `cache: "no-store"` and forward both headers |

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

A typed `queue_full` 429 additionally carries `Retry-After: <seconds>` (integer,
rounded up from `JOBS_RETRY_AFTER_SECONDS`). The envelope, the localized Russian
`detail`, `request_id` and `X-Request-ID` are unchanged; no other error status
receives this header. The Next proxies forward it verbatim. There is no
server-side automatic retry: the client resubmits after the hint.

`code` is stable and machine-readable (`unauthorized`, `origin_forbidden`,
`authentication_failed`, `identity_unavailable`, `too_many_requests`,
`empty_text`, `text_too_large`,
`invalid_keys`, `invalid_extension`, `invalid_package`, `encrypted_package`,
`zip_bomb`, `unsafe_xml`, `executor_busy`, `queue_full`, `result_not_ready`,
`result_expired`, `job_not_found`, `validation_error`, `bad_request`,
`not_found`, `conflict`, `payload_too_large`, `unsupported_media_type`,
`unprocessable`, `artifact_storage_unavailable`, `internal_error`). `detail`
stays Russian. Handler is `back/src/errors.py::install_error_handlers`; it logs
only exception *types*, never messages. The Next proxies forward `X-Request-ID`
verbatim. OpenAPI
declares this envelope (model `ApiErrorResponse`) for every non-2xx `/api/*`
response, including sanitized 422 validation errors.

### OpenAPI contract and generated types (§8.2)

`app.openapi()` is the single machine-readable contract. The deterministic
in-process export lives in `back/src/openapi_export.py` (no HTTP server, no DB);
the pinned, dev-only generator `swagger-typescript-api@13.15.0` emits types only
(`front/src/shared/api/generated/openapi.d.ts`) — no client SDK, no runtime
dependency. Regenerate and check freshness from the repo root:

```sh
bun run --cwd front gen:openapi
bun run --cwd front gen:openapi --check
```

The second command is the CI freshness gate (job `openapi-contract`). Generated
declarations are **compile-time only**; they do not validate responses at
runtime. PII-bearing internal models (`MaskedEntity`, `JobSubmitText`,
`JobKindInfo`) and FastAPI's `HTTPValidationError` are not in the schema.
Non-HTTP contracts are explicitly *not* covered: the ZIP-internal
`manifest.json`, the demasking keys YAML format, the `labels.yaml` →
`labels.generated.ts` catalogue, and the Next.js proxy routes. The client-only
`JobResult` (unpacked ZIP view) also stays handwritten in `jobs-types.ts`.

### Status codes

| Code | Meaning | Where |
|---|---|---|
| `200` | success | all |
| `202` | accepted as a durable job (`JobAccepted`) | oversized sync input, `POST /api/jobs` |
| `204` | cancelled (no response body) | `DELETE /api/jobs/{id}` |
| `401` | missing, invalid or stale signed identity | every `/api/*` route |
| `403` | write request has an unexpected Origin | write endpoints |
| `404` | unknown, other user's, ownerless or expired job/result | `/api/jobs/{id}`, `/result` |
| `409` | job not ready yet | `/api/jobs/{id}/result` |
| `413` | text/keys over `MAX_TEXT_CHARS`/`MAX_KEYS_CHARS`, or upload size/entry/zip-bomb limits | text + file endpoints |
| `415` | malformed / non-Word / encrypted OPC-ZIP package | file endpoints |
| `422` | request validation, empty text, invalid keys YAML, unknown job kind, wrong file extension | text + file + job endpoints |
| `429` | bounded sync executor or job queue full | sync endpoints, `POST /api/jobs` |
| `503` | artifact storage not ready (full/read-only volume): `artifact_storage_unavailable` | `POST /api/jobs`, oversized sync inputs redirected to jobs |

### Artifact storage readiness

Before a staging row or artifact is created, admission checks the private spool
(`JOBS_DIR`): a free-space floor `JOBS_MIN_FREE_BYTES` (default **1 GiB**) and one
small write/remove probe. The worker runs the same check at startup and exits
non-zero on failure. Both map every failure to the 503 envelope above with the
single code `artifact_storage_unavailable` and one of three Russian details
(uninspectable volume / insufficient free space / not writable). No job row,
partial artifact or ambiguous 500 is produced; worker-side transient job I/O
failures still use the existing bounded retry semantics. Tune the floor through
`JOBS_MIN_FREE_BYTES` on small volumes and keep the Prometheus alert threshold
in sync (see `docs/OPERATIONS.md` §"Self-monitoring and checks").

DOCX uploads are validated as OPC/ZIP packages (`docx_validation.py`):
actual streamed byte count (never Content-Length), entry count, uncompressed
size, compression ratio (zip-bomb), encryption, and hostile entry names
(absolute/drive/traversal/backslash/NUL/control/duplicate). Limits come from
`.env` (`UPLOAD_MAX_MB`, `MAX_TEXT_CHARS`, `MAX_KEYS_CHARS`) and apply to sync
routes and `POST /api/jobs` alike, before cache lookup or job staging. Output
ZIP entry names are flat and built from a shared sanitised filename stem. The
frontend is **not** a trust boundary — the backend enforces everything.

The optional pre-operation placeholder count has no HTTP endpoint or DTO. Its
client-only ceilings are `PLACEHOLDER_SCAN_LIMITS` in
`front/src/shared/api/placeholder-count.ts`: 25 MiB **compressed** input (the
default `UPLOAD_MAX_MB`, checked before reading the Blob), 10,000 entries and
64 MiB cumulative decompressed XML (enforced incrementally during inflate by
`bounded-zip-scan.ts`). These are usability limits pinned to the backend
defaults by a front-end drift test, not alternative validation; a deployment
that changes `UPLOAD_MAX_MB` must revisit them.

## Authentication profile endpoints

The browser-facing Next route and the protected FastAPI route share the path
`/api/auth/profile`. The Next route verifies the signed application session,
forwards the request to FastAPI and refreshes the theme in the signed session
cookie after a successful update. FastAPI persists the preference in
`users.theme`; the database is canonical and the session cookie is a cache for
the current page render.

| Method / path | Request | Success | Notes |
|---|---|---|---|
| `POST /api/auth/session` | No body; signed identity headers | `200 UserProfileResponse` | Login upsert; returns the stored theme, defaulting to `system` for a new user |
| `PATCH /api/auth/profile` | `ThemeUpdateRequest` with `theme: system \| light \| dark` | `200 UserProfileResponse` | Updates only the current authenticated user's theme |

Both backend routes require a fresh signed identity and an allowed `Origin`.
They are uncacheable. Invalid theme values return the standard sanitized
`422` error; missing identity returns `401` and a disallowed origin returns
`403`. The response contains only the theme preference, not profile claims.

## `GET /health`

Liveness probe used by the Docker healthcheck. `{"status": "ok"}`, always 200 —
the masker is deterministic, there is no model to load or warm up. Carries
`X-Request-ID`.

## `GET /ready` (Phase 6, §10)

Readiness probe: verifies the PostgreSQL substrate (and that the immutable
masking config is loaded). `200 {"status": "ready", "labels": 6}` or
`503 {"status": "not_ready", "reason": "Хранилище заданий недоступно."}`.
A DB failure logs only the exception type — no DSN, path, PII or keys. The
full readiness/liveness rollout (compose/CI healthchecks, front readiness)
remains part of the deferred observability stage.

## `GET /metrics` — Prometheus only (legacy JSON removed)

**BREAKING CHANGE — no compatibility window.** The legacy coarse JSON answer
(`{"active_jobs": …, "cache": {…}}`) was removed outright: there is no content
negotiation, no deprecation header and no fallback representation. Every
request returns the `dm_*` Prometheus exposition with
`Content-Type: text/plain; version=0.0.4; charset=utf-8`, whatever the
`Accept` header says, so a stale JSON client fails loudly on the content type.
The policy and the recorded interpretation are in `docs/WORKFLOW.md`
§Deprecation policy and `TODO.md` §"Legacy JSON `/metrics` sunset (P1-6)".

The scrape reads only the in-process registry (`back/src/metrics.py`); it makes
no PostgreSQL/Valkey call, so a dependency outage cannot degrade it. The
equivalent signals are `dm_jobs_active{kind}` (queue depth),
`dm_cache_operations_total` / `dm_cache_gc_*` (cache and GC), and
`dm_dependency_check_duration_seconds{outcome="error"}` plus a `/ready` 503
(dependency failures). No ids, inputs, keys, key names or filenames are exposed;
every label vocabulary is bounded. Prometheus/Grafana/alert wiring is unchanged
(`docs/OPERATIONS.md` §§4, 8; `docs/ARCHITECTURE.md` "Observability").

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
   the OPC package **from the staged path**, then either enqueues from that
   path (no full file in RAM) or materialises it only after the hard limits
   passed. Cleanup is exception/abort-safe on both file routes.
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

The immutable detector configuration remains the source of labels and rules.
The separate format-aware review-selection catalogue is exposed by
`GET /api/masking-profiles?format=text|docx|xlsx|pdf`; its templates select detector
categories and do not mutate that configuration. The frontend consumes the
generated label catalogue (`gen:labels`, CI freshness check).

## Review-selection catalogue and snapshot

`GET /api/masking-profiles?format=text|docx|xlsx|pdf` returns supported attributes,
groups, preset selections, registry/schema versions and format limitations.
Built-in presets are `ai` («Передача в нейросеть»), `external` («Передача
третьим лицам») and `public` («Публичное размещение»). The first excludes
`amount`; the second excludes `organization` and `amount`; the third includes
every category supported by the selected format. Money amounts run only when
the selection includes `amount`. Pasted text and TXT share the `text` catalogue.
The Next proxy adds an opaque, account-scoped `storage_scope` for local
preferences. Category selection is separate from the processing-protection
profile; availability of each handler is reported by the feature endpoints.

`POST /api/masking-profiles/snapshot` accepts a strict JSON object with
`format`, `profile_id`, `profile_version`, `registry_version` and
`attribute_ids`. It returns the canonical attribute order plus
`schema_version`, `engine_version` and a non-reversible `snapshot_id`. A stale
registry or incompatible format/selection returns 422. The snapshot contains no
document values. Review analysis identity additionally binds the source hash,
format, selected categories, immutable rule/configuration version and supplied
snapshot context.

A mask request may include the complete returned `profile_snapshot`. For
`/api/mask` it is a nested JSON object. For `/api/mask-file` and mask jobs it
is a JSON-encoded multipart field. The server verifies format, versions,
canonical attribute order and digest before cache access. A stale, altered or
incompatible snapshot yields 422. Omitting it retains legacy detection.
The ID contributes to the owner- and input-specific deduplication key. Workers
revalidate the stored selection before execution. Personal-result cache access
is disabled pending end-to-end isolation verification.

## Office review and original recovery

All Office endpoints require the authenticated identity and the normal Origin
check for writes. `GET /api/office/features` reports readiness for each of
`docx`, `xlsx`, `xlsm` and `rtf`. RTF is available only when the isolated
converter passes its readiness probe.

`POST /api/office/documents` accepts one multipart `file`, a JSON-encoded
`profile_snapshot` and `processing_profile` (`basic`, `enhanced`, `strict`,
default `basic`). It returns 202 with an opaque document id, revision and
state. The snapshot format must be `docx` for DOCX/RTF or `xlsx` for
XLSX/XLSM. `GET /api/office/documents/{id}` reports processing progress and,
when ready, the review fragments and proposals for that owner. The review JSON
contains document content and has the usual `no-store` headers. A different
owner receives 404. RTF inputs are limited to 8 MiB; the configured upload
limit also applies when it is lower.

`PATCH /api/office/documents/{id}` takes the current `revision` and a bounded
`decisions` array. Every accepted or rejected proposal has an `id` and
boolean `accepted`; manual ranges also carry their exact source coordinates,
category and text. The request stream is capped at 4 MiB plus 8 KiB of JSON
envelope before parsing, independently of `Content-Length`. The serialized
decisions have a 4 MiB limit. A successful edit increments the revision and revokes an
earlier result. Stale revisions return 409.

`POST /api/office/documents/{id}/confirm` accepts `revision` and the optional
boolean `allow_no_matches`. It returns 202 while the worker verifies the
decisions and creates the result. Unresolved or overlapping decisions and
unsupported content prevent publication. Zero proposals require explicit
`allow_no_matches=true`. `GET /api/office/documents/{id}/artifacts/result`
and `/artifacts/keys` serve only the current confirmed revision. `/artifacts/pair`
returns its bound document and keys together for browser-side packaging.
`DELETE /api/office/documents/{id}` revokes the review and requests
cancellation. Internal Office job results are not exposed by the generic job
result endpoint. `POST /api/office/documents/{id}/retry` restarts a failed
analysis only while the original is still available; a failed confirmation
must be reopened and confirmed from its review instead.

`POST /api/office/recover` accepts multipart `file`, separate `keys` and
`processing_profile`; it returns 202 `{job_id, status_url}`. Poll the generic
job status, then `GET /api/office/recover/{job_id}` streams the recovered
original DOCX, RTF, XLSX or XLSM for that owner. The result bytes must match the
pair exactly; saving them elsewhere can break the binding. An XLSM result is
an XLSX without macros, while its recovered original can contain macros.
Re-uploading a valid pair in another authenticated session is supported. See
`docs/DOCX_SUPPORT.md` and `docs/XLSX_SUPPORT.md` for admission and limitations.

`POST /api/office/batches` accepts a ZIP and a DOCX `profile_snapshot`. Before
submitting any review it validates all archive paths, duplicate names,
compression methods, declared and actual sizes, CRCs and supported file
signatures. The bounds are 20 entries, 20 MiB compressed, 100 MiB expanded,
25 MiB per file and 8 MiB per RTF; a lower configured upload limit also applies
to the ZIP. Nested ZIPs and encrypted members are
rejected. Unsupported files are reported as skipped. Each supported DOCX,
RTF, XLSX or XLSM becomes a separate owner-scoped Office review in the queue;
Excel receives a newly validated snapshot of the same selected categories.
The 202 response reports acceptance or a safe error for each entry, including
when queue admission or RTF availability fails for an individual file. The
browser can package confirmed results and bound keys into numbered pairs and
recover all of them before offering an originals-only ZIP. Recovery accepts at
most 20 pairs and 100 MiB, rejects unexpected paths, duplicates and nested
entries, and does not publish an archive if any pair fails.

## PDF review and conversion (`/api/pdf`)

`GET /api/pdf/features` reports handler readiness. `POST /api/pdf/reviews`
accepts multipart `file`, `mode` (`mask` or `convert`), the applicable category
snapshot and `processing_profile`; it returns 202 `{job_id, status_url}`.
`GET /api/pdf/jobs/{id}` reports status, phase, progress, safe error details,
the bound profile and the review when ready. Each id and artifact is scoped to
the authenticated owner. Upload, page, raster, OCR and result limits are in
`docs/PDF_OCR_MVP.md`.

`POST /api/pdf/jobs/{id}/actions` submits `mask_export`, `mask_rotate`,
`convert_docx`, `convert_xlsx`, `convert_rotate`, `convert_spelling` or
`convert_reocr`; the 202 response names another job. Action requests bind to
the review source and page hashes. Export also carries `draft_revision` and
must match the saved draft; stale revisions and changed runtimes return 409.
`GET`/`PUT /api/pdf/jobs/{id}/draft` reads or updates `{revision, draft}` with
optimistic concurrency. JSON edits are limited to 4 MiB plus envelope.
`GET /api/pdf/jobs/{id}/files/{name}` serves only a fixed set of owner-matched
page images, export files, optional pixel keys and helper/handoff JSON.
`POST /api/pdf/recover` accepts the masked PDF and pixel keys and returns a
202 job; `restored.pdf` is downloaded from its file endpoint. A failed PDF job
with retained input may be retried at `POST /api/pdf/jobs/{id}/retry`.

Masking produces a flattened raster PDF; optional pixel keys recover the
visible raster, not the original PDF bytes. Recognized DOCX/XLSX contain
unmasked text until handed to Office review. Re-OCR and spelling suggestions
require user approval. PDF formats and safety limitations are documented in
`docs/PDF_OCR_MVP.md` and `docs/PDF_TO_DOCX_MVP.md`.

## Protection and browser packages

Processing protection is separate from category presets. Each Office or PDF
review stores its selected profile; enhanced text uses the enhanced worker and
strict operations use a one-shot handler. An unavailable or mismatched
handler returns a safe 503/409 and is never replaced with a weaker profile.
The browser uses the stronger of the document's recorded minimum and the
current choice when offering keys. Basic keys may be plain or protected with a
password of at least eight characters. Enhanced keys require at least eight;
their ZIP leaves the document readable by default. Strict keys and ZIP require
at least twelve. The optional whole-ZIP encryption is separate from protected
YAML. Passwords and key encryption are handled in the browser and are never
sent to the service. Document-only and originals-only ZIPs have no automatic
password protection.

## Personal queue (`/api/queue`)

`GET /api/queue` returns this authenticated owner's Office reviews, PDF
workflows, recovery operations and generic jobs in descending creation/id
order. `category` accepts `all`, `active`,
`review`, `done`, `error` or `cancelled`; `limit` is 1–50 (default 20) and
`cursor` continues the current ordering. Counts cover all categories, not only
the current page. Each request reconciles up to 50 finished Office operations
independently of the current filter, so a larger backlog may take several
refreshes to settle. Entries contain safe status, progress, deadline and a sanitized
display name read from private artifacts; the name is never stored in SQL or
logs. Missing names fall back to a format label. Internal Office jobs and their
archives do not appear as generic entries.

`DELETE /api/queue/jobs/{id}` revokes an owned terminal result (including PDF
descendants) and
returns 202; worker cleanup removes its files. Active generic jobs use the
existing cancellation endpoint. Office entries use the Office delete endpoint.
The queue and artifacts use the same authentication and no-store policy as the
rest of the API.

The queue can collect up to 20 confirmed Office results in a documents-only
ZIP or a bound-pair ZIP, each limited to 100 MiB. Any failed or cancelled
fetch prevents archive download. `POST /api/queue/jobs/{id}/retry` retries a
failed Office recovery while its input and keys are retained; the profile and
owner are preserved. Failed PDF and Office recovery inputs are retained only
until job expiry or owner deletion for this retry.

`DELETE /api/queue` revokes the owner's current database snapshot across all
pages, marks running jobs for cancellation and returns `{deleted, pending,
failed}`. Revocation is immediate; `pending` counts entries awaiting background
artifact cleanup, and `deleted` is zero until that cleanup happens. Work
inserted after the snapshot is not affected. The worker collects terminal
jobs and deleted Office reviews in bounded batches. If a concurrent update
prevents the snapshot from being revoked, the transaction rolls back and the
endpoint returns `queue_changed` (409).

## `POST /api/mask`

The `MaskRequest` body requires `text` and accepts a `text` snapshot. The
200 `MaskResponse` includes `profile_snapshot` only for an explicitly selected
profile. The same field in a job's `result.json` restores the selection after
reload. A request without a profile returns the following shape.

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
- Empty/whitespace text → 422; over `MAX_TEXT_CHARS` → 413. Over
  `SYNC_MAX_TEXT_CHARS` → `202 + JobAccepted` (below).

## `POST /api/unmask`

Body (`UnmaskRequest`): `{"text": "<masked>", "keys": "<YAML>"}`.
Response (`UnmaskResponse`, 200): `{"text": "<restored>"}`.

Restoration scans the masked input once. Replacement values are never
reinterpreted as placeholders. Unknown placeholders stay as-is. Keys are
validated by `validate_keys_yaml` first (see `docs/MASKING_CONFIGURATION.md`): invalid →
422 with a Russian `detail`. Oversized text/keys → 413. Over
`SYNC_MAX_TEXT_CHARS` → `202 + JobAccepted`.

## `POST /api/mask-file`

The multipart body contains `file` (`.docx`) and an optional `profile_snapshot`
for the `docx` format. The response is a **flat ZIP** (200,
`application/zip`, `Content-Disposition: attachment`, `Cache-Control: no-store`)
— not a bare `.docx` — containing the same entries for sync and job paths (§7):

| Entry | Content |
|---|---|
| `<base> (замаскированный).docx` | masked document, formatting preserved |
| `<base> (ключи демаскировки).yaml` | demasking keys |
| `manifest.json` | versioned result manifest (statistics, coverage, versions) |

There are **no semantic `X-Masked-*` / `X-Docx-*` headers**: all metadata
lives in `manifest.json`. The frontend requires and validates the manifest.
Genuinely unprocessable content (embedded OLE/binary objects, unsafe XML) is a
strict 422 — no best-effort warning. Non-`.docx`/empty → 422;
malformed/oversized/encrypted DOCX → 415/413. Over `SYNC_MAX_DOCX_BYTES` or
`SYNC_MAX_DOCX_PARAGRAPHS` → `202 + JobAccepted`.

## `POST /api/unmask-file`

Multipart: `file` (masked `.docx`) + `keys` (YAML as a form field). Response is
a **flat ZIP** (200, `application/zip`, `Cache-Control: no-store`):

| Entry | Content |
|---|---|
| `<base> (демаскированный).docx` | restored document |
| `manifest.json` | versioned manifest with `statistics.unused_keys` |

The `<base>` has an optional ` (замаскированный)` suffix stripped so names don't
double up. PII values never ride in headers (`X-Unused-Keys` was removed in
F-05). Invalid keys → 422; file validation → 415/413 as above. Over the sync
thresholds → `202 + JobAccepted`.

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
    "processed": [
      { "name": "word/document.xml", "category": "main_document", "text_nodes": 3 }
    ],
    "unprocessed_text_parts": [],
    "rejected_parts": [],
    "raster_image_ocr": "not_performed"
  },
  "cache": { "hit": false, "namespace_version": 1 }
}
```

`unmask_file` reports `statistics.unused_keys` instead of occurrence counts.
`processed_parts` includes every inspected supported part even with zero
detections; `complete` is true only when the supported scope was fully
inspected and no text-bearing part was unprocessed/rejected — such documents
are rejected with 422 rather than delivered as a misleading success. The
client accepts only `complete === true` with both
`coverage.unprocessed_text_parts` and `coverage.rejected_parts` empty: a
`complete` of `false`, missing, `null` or any non-boolean is rejected
regardless of the arrays, and a non-empty exception array is rejected even
when the flag is true. The frontend rejects a missing/malformed/wrong-version
manifest with a clear error. `cache.hit` describes **the request currently
served**: a cache hit returns a freshly built ZIP whose manifest says `true`,
while the immutable
content-addressed cached artifact keeps its original `false` and is never
mutated in place. This is identical on sync file routes and job results.
See `docs/DOCX_SUPPORT.md`.

The ZIP-internal manifest is **not** an HTTP DTO: the generated
`front/src/shared/api/generated/openapi.d.ts` does not describe it, and a
compile-time type assertion never validates bytes from a file/network. The
frontend therefore parses it as `unknown` and fully validates every field against
the exact producer contract in `front/src/shared/api/manifest-validation.ts`:
`schema_version === 1`, `operation` equal to the expected one, `status ===
"succeeded"`, `complete === true` with empty `unprocessed_text_parts` and
`rejected_parts`, both nested objects (`input`, `output`, `cache`) and the
`statistics` / `coverage` objects, every array and its item types, every enum
value, and non-negative safe-integer counts (negative, fractional,
`NaN`/`Infinity` and huge numbers are rejected). `mask_file` requires `total_occurrences`,
`occurrences_by_label` and `unique_by_label`; `unmask_file` requires
`unused_keys`. Known optional fields (`output.keys_name`,
`coverage.processed`, and the opposite operation's statistics fields) are
type-checked when present; unknown extra fields are tolerated for backward
compatibility. Any failure throws `ManifestValidationError` with a stable
machine code (`manifest_malformed`, `manifest_version_unsupported`,
`manifest_invalid`) and a fixed Russian detail that echoes no input, value or
filename — never a fabricated "0 entities" result. The earlier partial-check
defect is fixed here; its change history is in git.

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
| `profile_snapshot` | Optional JSON string for `mask_text` (text or TXT) and `mask_file` (DOCX). Restoration jobs reject this field. |

Response 202 (`JobAccepted`):

```json
{
  "job_id": "<opaque uuid4>",
  "status": "queued",
  "status_url": "/api/jobs/<id>",
  "result_url": "/api/jobs/<id>/result"
}
```

Inputs are spooled to the private `jobs-data` volume under the opaque id. The
PostgreSQL row stores `owner_sub` and operational metadata, never input text,
keys, entity values or filenames. Status, result and cancellation queries are
filtered by the authenticated subject; a different user's UUID and a legacy
ownerless job return the same 404 as a missing id. New cache keys and active-job
deduplication include the owner scope. The global bounded queue
(`JOBS_MAX_ACTIVE`) still returns 429.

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
`cancelling` until the worker acknowledges it at a checkpoint). `phase`/`progress` are coarse phase indicators, **not** a percent-accurate
widget (explicitly out of scope per maintainer decision). `error_code` is a safe
code — never exception text or input values. Unknown id → 404. There is no PII
in any status field. `front/src/shared/api/jobs.ts::waitForJob` polls
`status_url` with backoff (bounded attempts, `AbortSignal`), then fetches the
result.

### `GET /api/jobs/{id}/result`

One **flat ZIP** (200, `application/zip`, `Cache-Control: no-store`):

| Job kind | Entries |
|---|---|
| `mask_text` / `unmask_text` | `result.json` — the **exact** canonical `MaskResponse` / `UnmaskResponse` (ZIP wrapping is transport only) |
| `mask_file` | masked `.docx` + keys `.yaml` + `manifest.json` (same as sync) |
| `unmask_file` | restored `.docx` + `manifest.json` (same as sync) |

Only the four kinds above can expose a generic result. Internal workflow jobs
have a null `result_url` and return 404 here, including for the owner. Public
jobs return 409 before success and 404 for an unknown id, another user's id
or an expired artifact (TTL `JOBS_TTL_SECONDS`). The front unpacks `result.json` via
`jobToMaskResponse`/`jobToUnmaskResponse` and the file ZIPs via
`jobBundle`/`jobRestoreBundle` (`front/src/shared/api/mask-helpers.ts`).

### `DELETE /api/jobs/{id}`

Request cancellation of a queued/running job → 204. Unknown id → 404; a job
that already reached a terminal state returns 409/404 (the cancellation was
not accepted). The client must check the HTTP status: only a 2xx counts as
confirmed, a network error or 5xx leaves the job active and polling running.
Aborting local polling (`AbortController`) never cancels the server job.
Worker cancellation is cooperative at window/part checkpoints and is fenced;
a lease loss is reported separately and never triggers stale-owner cleanup.

## Frontend proxy contract

| Browser path | Next route | Backend path | Timeout |
|---|---|---|---|
| `/api/mask` | `app/api/mask/route.ts` | `/api/mask` | 15 s |
| `/api/mask-file` | `app/api/mask-file/route.ts` | `/api/mask-file` | 120 s (streamed upload) |
| `/api/unmask` | `app/api/unmask/route.ts` | `/api/unmask` | 15 s |
| `/api/unmask-file` | `app/api/unmask-file/route.ts` | `/api/unmask-file` | 120 s (streamed upload) |
| `/api/jobs/*` | `app/api/jobs/[...path]/route.ts` | `/api/jobs/*` | 15 s submit/status/cancel, 300 s result download |
| `/api/health` | `app/api/health/route.ts` | front-local | — |

`front/src/instrumentation.ts` installs a global undici `Agent` with
`headersTimeout: 60_000` / `bodyTimeout: 600_000` as a finite outer net only.
The canonical map is `front/src/shared/api/timeouts.ts` (see the timeout table
earlier in this document); `shared/api/proxy.ts::postToBackend` combines it with
the incoming request's abort signal. Long work never depends on a held-open
HTTP connection — it goes through `/api/jobs`.
