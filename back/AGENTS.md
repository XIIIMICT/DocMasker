# back/ — backend agent guide (level 2, global)

The root `AGENTS.md` is the entry point. This file owns **backend-wide** facts
only. Area detail lives in:
- `back/src/masking/AGENTS.md` — detectors, config/exceptions, keys, OOXML,
  windowing, result manifest.
- `back/src/jobs/AGENTS.md` — PostgreSQL schema/state machine, fencing,
  heartbeat, cancellation, TTL, artifact spool, Valkey cache.
- `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/OPERATIONS.md`,
  `docs/TESTING.md`, `docs/adr/` — durable specifications.

## Stack & commands

FastAPI on Granian, Python **3.15** (**uv**); natasha + phonenumbers + regex,
`py-yaml12` keys; SQLAlchemy 2 sync + psycopg 3 + Alembic; Valkey cache.
Alpine image, runs as `appuser`; dev CMD uses `--reload-ignore-dirs jobs`.

```sh
uv run --directory back ruff check --fix
uv run --directory back ruff format
uv run --directory back ty check --python-platform linux
uv run --directory back pytest -q        # offline, filterwarnings=error, ≥80% branch
uv run --directory back python -m src.masking.validate_config
```

Module map: `src/main.py` (app + `/health` `/ready` `/metrics` + error handlers),
`src/errors.py`, `src/config.py`, `src/api.py`, `src/uploads.py`, then the two
area trees above. Tests: `back/tests/` (see `docs/TESTING.md`).

`src/auth/` contains the private Telegram approval endpoints and PostgreSQL
auth repository. These routes require the server-only `AUTH_BRIDGE_SECRET`;
`auth_accounts` stores Telegram numeric IDs and approval state only. Never log
bot tokens, OIDC credentials, webhook payloads, Telegram IDs or usernames.

## Backend-wide landmines

1. **`setuptools<81` is a hard runtime pin.** `natasha`→`pymorphy2` imports
   `pkg_resources` at runtime; setuptools ≥81 removed it on Python 3.15. The
   pinned version also emits a `UserWarning`, so `filterwarnings=error` needs
   the scoped ignore in `pyproject.toml`. Never "clean up" either.
2. **Deprecated APIs fail the suite.** Use
   `status.HTTP_422_UNPROCESSABLE_CONTENT`, not `..._UNPROCESSABLE_ENTITY`.
   Any new endpoint path tests hit must use non-deprecated symbols.
3. **CPU *and* IO work must leave the event loop** (`masking/executor.py`):
   `run_cpu` (bounded CPU pool, `JOBS_CONCURRENCY * 2` slots, overflow → 429)
   and `run_blocking` (separate bounded IO pool, `DB_POOL_SIZE +
   DB_MAX_OVERFLOW` slots). One semaphore must not stand in for all resource
   limits. API startup warms each CPU-pool detector thread before serving;
   worker startup warms each job-pool thread. Never call maskers,
   `job_repository()` DB methods, ZIP/XML parsing or large hashing directly in
   `async def`.
4. **One error envelope everywhere** (`src/errors.py`): `{code, detail,
   request_id}` + `X-Request-ID`. `code` stable/machine-readable, `detail`
   Russian. No traceback, path, DB message, PII, keys or submitted values ever
   leak; 500 logs only the exception *type*. Statuses: 413/415/422/429/409/404;
   full contract in `docs/API.md`.
5. **Streaming bounds are real limits.** `uploads.py::stage_upload` counts
   streamed bytes (Content-Length is not trusted), validates from the staged
   path, and cleans up on error/abort; results use `FileResponse`. The sync
   file endpoints still hold one small package in memory — documented, not
   claimed as streaming. See `docs/API.md` §Streaming.
6. **Settings are cross-validated** (`config.py`): positive limits/TTLs,
   PostgreSQL-only URL, lease/heartbeat/DB-connect relation, worker
   concurrency ≤ pool capacity, sync thresholds ≤ hard limits, cache secret
   when enabled. `test_settings_validation.py` covers it; never relax them.
7. **`MASK_LABELS` fails startup**; profile APIs/fields were removed in Phase
   4. `GET /api/labels` is the single canonical catalogue. `/ready` checks
   PostgreSQL; `/metrics` exposes coarse safe counters only.
8. **§8.2 (OpenAPI → TS types) is deferred by maintainer decision.** Do not
   add `openapi-typescript`/generated `schema.ts`/CI freshness gate; see
   `TODO.md`.
9. **Windows/PowerShell mangles UTF-8 request bodies.** Put JSON in a UTF-8
   file and POST with `curl.exe --data-binary @file`, or run inside a container.
   Corrupted Cyrillic in the response is a harness artifact, not a server bug.
10. **Never commit credentials or private `exceptions.yaml`** (gitignored;
    mounted read-only). CI uses `exceptions.example.yaml`. No PII in rows,
    logs, metrics, cache keys or error details — see `docs/SECURITY.md`.

When behavior changes, update the matching area guide and `docs/` file in the
same change; keep each fact in exactly one home.

## Scanned PDF review

`src/pdf_ocr/` is the isolated raster OCR area; its local MVP contract, engine
benchmark and explicit limits live in `docs/PDF_OCR_MVP.md`. Never route PDF
through the DOCX/XLSX mask/key services. Native OCR/PDFium runs in a monitored
child process, not on the API event loop. Keep the synthetic fault executable
in local test configuration only; never expose an HTTP failure-injection flag.
OCR entity geometry preserves visual lines and ruled-cell boundaries. Flag a
page for manual review if oversized OCR tokens cross a table rule and return
their geometry separately from findings. Keep wrapped
text within a cell supported. The layout contract lives in `docs/PDF_OCR_MVP.md`.
Covering-mask decisions preserve the complete original candidate set; validate
explicit `merged_into` ownership before painting. Page OCR words are immutable
provenance for the card text, never an exported PDF text layer. The merge and
cache-version contract is owned by `docs/PDF_OCR_MVP.md`.
`src/pdf_to_docx/` converts corrected OCR blocks into a new DOCX or text-only
XLSX source, then hands it to existing format review. Its durable contract and
pending-only workbook hints live in `docs/PDF_TO_DOCX_MVP.md`.

Opt-in PDF pixel keys and restoration live in `pdf_ocr/recovery.py` and the
existing native child/queue adapters. Irreversible PDF remains the default.
Never route this schema through Office key services or parse untrusted PDF
recovery archives on the API event loop. Full contract: `docs/PDF_RECOVERY.md`.

Native OCR runs with one OpenMP/BLAS thread per process. Small numeric/cell
retries use bounded image-list batches with TSV page-number binding; retain
empty crop slots and exact source geometry. Runtime limits and validation live
in `docs/PDF_OCR_MVP.md`.

## Document authority

The default-off `src/office/` stages add server revision authority and portable
exact-original v2 capsules through the existing queue. Never route a strict request to the shared runner. Keep native parsing in the
credential-free Linux helper, never in the API or key-bearing worker. Canonical
flags, support/refusal matrix, absolute retention and key recovery contract:
`docs/OFFICE_STAGES.md`.

Native DOCX Custom XML cleanup belongs to the confined review preparation.
Confirm the stored review copy and seal the untouched original. RTF conversion
keeps its existing normalization and inventory checks.

Excel package classification reads the effective workbook content type.
Ordinary XLSX and macro-free conversion both use the existing Office part and
relationship allowlist before opening workbook content.
For a residual-value failure after XLSX/XLSM confirmation, reserve the retry
against the same review revision. Keep the narrow, source-bound numeric-field
verification rule in `docs/OFFICE_STAGES.md`.

All HTTP document routes inherit `auth/access.py::document_access`; workers use
trusted internal context. Preserve ContextVar propagation through both executors
and owner checks on artifact access. Migration and security contract:
`docs/SECURITY.md`. Native helper environments must use `native_environment`;
never forward application credentials or load the app dotenv in a parser child.

Strict TXT uses the Office one-use socket. The optional STRICT_PDF_SOCKET is a separate one-use service for marked scan review/export and every PDF restore. Keep the bounded startup wait on the designated one-use socket and fail closed if it stays unavailable.

The enhanced worker claims only its own queue. Keep an admitted processing
policy on documents and PDF jobs, including batch children. See
`docs/PROCESSING_PROFILES.ru.md` for the supported routes and acceptance matrix.

Use MAX_RETENTION_SECONDS for the absolute two-hour Office deadline, including batch parents. Never renew on read. See docs/OFFICE_STAGES.md.
Validate every exact-original pair before returning a batch recovery archive. Errors identify only the safe entry index.

## Unified queue removal

`office/queue.py` owns queue-wide removal; never substitute a paginated UI list
for the server snapshot. Preserve owner scope, pending cancellation and partial
failure counts. `jobs/admission.py` serializes queue removal and PDF publication
per owner on the shared spool; PDF derivatives must revalidate their parent
inside that boundary. Runtime-role grants are explicit and fail closed for new
tables; readiness must exercise jobs permissions rather than only `SELECT 1`.

In the opt-in parallel profile, capacity follows the native supervisor through
caller death. Keep physical guard transport out of the parser and keep local
PDF helpers on the same spool lock. The Linux supervision and offline recovery
contract is in `docs/PARALLEL_PROCESSING.md`.
