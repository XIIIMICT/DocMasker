# jobs/ — durable jobs hot-path guide

Level-2 guide for the PostgreSQL-backed job system. Durable decisions and
contracts live in `docs/` — link, do not duplicate:
`docs/adr/0003-postgres-job-foundation.md`, `docs/ARCHITECTURE.md`, `docs/API.md`,
`docs/OPERATIONS.md`. Shared backend commands and safety rules are in `back/AGENTS.md`.

## Substrate & schema

- PostgreSQL only (ADR-0003 supersedes ADR-0002's SQLite decision): `repository.py` uses SQLAlchemy 2 sync + psycopg 3 and Alembic `0001_jobs`. **No SQLite fallback**, no `create_all()`. Integration tests need a real `TEST_DATABASE_URL`; without it the job tests skip.
- One shared `MetaData` (`schema.py`) backs the migration and the repository, so they cannot drift. The `jobs` table stores only opaque artifact ids and a safe `error_code` — no PII, keys, entity values, filenames or raw exception text in rows, logs or metrics.
- State machine: `staging → queued → running → succeeded | failed | cancelled | expired`, plus `cancelling` for in-flight cancellation. `ALLOWED_TRANSITIONS` is enforced centrally in the repository; the DB CHECK only guards the status vocabulary. Terminal states may only go to `expired` (GC); nothing leaves `expired`.

## Enqueue & claim

- Atomic enqueue: `create_staging` inserts a `staging` row in a short transaction (counts `staging|queued|running|cancelling` as active; `JobQueueFullError` → 429; attaches to an identical active job by `cache_key` within the same owner), then `publish_staging` moves `staging → queued` **only after** input/keys artifacts are durable; `abort_staging` moves to `failed` with idempotent cleanup. Staging rows are never claimable.
- Claim (`claim_with_owner`): one transaction reclaims expired leases (fresh token, `attempt += 1`, `worker_lost`/`attempts_exhausted`), then `SELECT … FOR UPDATE SKIP LOCKED` the oldest eligible `queued` row, sets `running`, and assigns a fresh `uuid4()` fencing token plus `worker_id`.
- One pooled engine, short sessions; never hold a transaction while masking/DOCX/ZIP/filesystem work runs. Ownership checks use PostgreSQL `clock_timestamp()` to avoid app-clock skew.

## Fencing, heartbeat, cancellation, failure

- Every mutation (`heartbeat`, phase, `succeed`, `fail`, `acknowledge_cancel`) is guarded by `worker_id + lease_token + lease_until > now` and checked by affected-row count, so a stale worker cannot transition or publish anything.
- Independent `Heartbeat` thread renews the lease at `lease_seconds / 3` (floor 0.1 s), separate from the blocking masking thread. A transient DB error in the heartbeat is logged by exception **type** and retried; it does not kill the thread or mark ownership lost. `run()` polls via `_claim_safe()` / `_sweep_safe()`: a transient PostgreSQL outage (e.g. a database restart) yields an empty poll with bounded backoff instead of killing the worker (`test_jobs_worker.py::test_worker_poll_survives_transient_db_error`, `::test_heartbeat_survives_transient_db_error`). In-flight jobs are still recovered by lease expiry/fencing. `SIGTERM` stops new claims but keeps heartbeating in-flight jobs while they drain; forced termination is recovered by lease expiry with bounded attempts.
- `request_cancel` makes a `queued` job terminal immediately; a running job is only marked `cancelling` and the worker acknowledges at cooperative checkpoints (between windows) — never pretend a Python thread was killed. Cancelled jobs never publish a result.
- Claim reaps an expired `cancelling` lease to fenced `cancelled`, so a worker
  crash during cancellation cannot permanently block Office admission. This
  revokes publication; native scratch has its own bounded cleanup deadline.
- `worker.py::classify`: deterministic input/format/config errors (`invalid_input`, `invalid_keys`, `invalid_package`, …) are non-retryable; transient `dependency_unavailable`, `artifact_io`, `worker_lost`, `internal_error` get bounded retry with exponential backoff (`next_attempt_at`, `attempt < max_attempts`). Unexpected internal errors get at most one retry.

## TTL / GC

- Active jobs never expire. The TTL clock starts when the job reaches a terminal state (`succeed` / terminal `fail` set `result_expires_at = now + jobs_ttl_seconds`); `expired_jobs` sweeps only terminal rows past that deadline and `remove_expired` deletes rows after their artifacts are gone. GC never touches active rows.
- Queued jobs past their queue deadline transition to `expired` with `error_code = queue_timeout`. Failed/cancelled rows get a bounded retention before sweep.

## Artifacts & cache ownership

- Private `jobs-data` volume; `storage.py::ArtifactStore` owns `<jobs_dir>/<job_id>.input|.keys|.result` — id-keyed suffixes only, uuid4-validated keys (no path traversal), atomic temp-file + `os.replace` writes. TTL sweep removes artifacts of expired jobs; results are served via `FileResponse`. Large ZIP/DOCX never enter Valkey or job rows.
- `cache.py` owns Valkey: versioned HMAC-SHA256 key `docmasker:result:v{N}:{operation}:{HMAC}` over a canonical fingerprint of exact input/keys bytes, normalized output name and every version/digest that can change output (`MASKING_RULESET_VERSION`, `MASKING_CONFIG_DIGEST`, `RESULT_MANIFEST_VERSION`, `KEYS_FORMAT_VERSION`, `DOCX_TRANSFORMER_VERSION`, `CACHE_NAMESPACE_VERSION`). **Bump these whenever output semantics change** or stale results will be served.
- Review-result metadata changes (including proposal annotations such as `dictionary_match`) also require bumping `ENGINE_COMPAT_VERSION` so older cached review JSON is not reused.
- Office author-field recovery uses the complete separate YAML. Foreign/malformed
  bindings are terminal `invalid_keys`, not retryable worker failures. See
  `docs/CORE_METADATA.md`; the compatibility bump also invalidates old exports.
- Valkey stores only compact artifact references (immutable, hash-verified blobs in the private `cache/` spool); missing/corrupt artifact = miss + eviction, outage = miss, never 500. Writes happen **only after** the fenced `succeeded` transition — failed/cancelled jobs never populate the cache. Dedupe identical active jobs in PostgreSQL (`create_staging`), not a Valkey lock. Never log the fingerprint, full key, inputs or keys.
- Large DOCX review detection and application use `review_docx` / `apply_review` kinds in this queue. Proposal results are a `review.json` archive entry; original DOCX and decisions remain private spool artifacts, never DB columns or logs. DOCX scan progress is based on main-document paragraphs; migration `0002_review_docx_job` expands the kind constraint without rewriting `0001_jobs`.
- Large Excel proposal detection may use `review_xlsx`; it stores the source and structural assignments only in private job artifacts and returns proposals as `review.json`. Migration `0004_xlsx_review_job` extends the kind constraint. Progress during workbook loading is indeterminate; detection progress is based on processed worksheet rows.
- Interactive review source sessions share the private jobs volume under
  `review-sessions/`; their opaque UUIDv4 filenames carry no user filename or
  document metadata. `ReviewSessionStore` refreshes the inactivity TTL on each
  access, and `Worker.sweep()` deletes expired session sources alongside job
  artifact cleanup. Keep legacy file-upload API contracts working.

## Required tests

`test_jobs_*.py` (`test_jobs_store.py`, `test_jobs_worker.py`, `test_jobs_api.py`,
`test_jobs_routing.py`), `test_cache.py`, `test_executor.py`, `test_uploads.py`,
`test_settings_validation.py`. Cross-field settings validation: positive limits/TTLs/timeouts,
PostgreSQL-only URL, lease > heartbeat/DB-connect timeout, concurrency ≤ pool capacity,
sync thresholds ≤ hard limits, cache secret when enabled — never relax these to silent
zero/negative values. Failure-injection tests cover stale fencing, cancellation without
publication, long jobs across lease intervals, queue-full staging cleanup and active-row retention.

- XLSX review job metadata now carries `{assignments, include_amounts}`. Keep
  compatibility with already queued assignment-list payloads; the flag is
  strict boolean and affects analysis only. Monetary export remains the
  separate validated review flow in `docs/XLSX_MONEY_EXPORT.md`.

- Selective review jobs retain optional `selected_types` in options/fingerprints
  and optional `analysis_id` in apply envelopes. Preserve legacy list/bool
  payloads. Do not store this source-bound review content in DB rows/logs.
  Selective response shape and cache compatibility are specified in
  `docs/REVIEW_TYPE_SELECTION.md`.

- `review_pdf` uses the existing private spool, fencing, progress and terminal
  TTL. Migration `0005_pdf_ocr_review_job` extends the kind vocabulary. The
  claim transaction enforces one running or cancelling PDF across both
  lanes. Keep the native spool lock and lease fencing. See `docs/PDF_OCR_MVP.md`
  and the owner-scoped operator list in `docs/API.md`.

- `review_pdf_docx` uses existing worker/artifact/fencing lifecycle and migration
  `0006` after parent OCR migration `0005`. Share the execution slot with
  `review_pdf`; both native runners lock the same spool parent.
  Converter output contracts and pending XLSX handoff hints live in
  `docs/PDF_TO_DOCX_MVP.md`. Never add a process-local converter scheduler.

- `apply_pdf` / `restore_pdf` use migration `0008` after document ownership
  migration `0007`. Share the same PDF-family execution slot and native spool lock;
  publish a single complete result archive through ordinary worker fencing.
  Key/PDF individual downloads still require owner-checked succeeded state.
  Versioned schema, sensitive keys, resource and cleanup contract:
  `docs/PDF_RECOVERY.md`. Do not parse recovery uploads in API/worker threads.

Optional operator `profile_snapshot` metadata is validated/captured in review
options/results and fingerprints, never in job DB rows. Legacy jobs without it
keep their original contracts. See `docs/MASKING_PROFILES.md`.

## Security boundary

Authenticated jobs persist their owner and bypass persistent result caching.
Status/result/cancel and PDF consumers must use the owner-checked repository
read before touching private files. Review sources and metadata are owner scoped.
Leased temporary workspaces and orphan GC contracts: `docs/SECURITY.md`.

The Office deadline starts at upload and also bounds batch children. PostgreSQL determines expiry. The worker removes files after cancellation acknowledgement. Keep shorter job TTLs and cap both job and cache settings at two hours.

## Owner queue removal boundary

Queue removal and PDF admission share `admission.owner_serialized` on the existing
shared artifact spool. It does not open a database transaction during file IO.
Never unlink an admission lock while it may be held. PDF derivatives revalidate
the live parent inside admission before creating a staging row. Keep this owner
boundary when changing queue deletion or resumable rotations.

Office launch/batch paths already hold document file locks. Their queue
publication must not wait for the owner PDF-admission lock: queue-wide removal
holds that owner lock before acquiring Office file locks. Preserve this order;
`pdf_admission` therefore serializes only review_pdf/apply_pdf publication.

## Parallel admission and publication

Keep the spool publication lock across the fenced DB update, final rename and
commit. Stage and fsync the complete result in a leased workspace first.
Successful cancellation acknowledgement and owned terminal failure are the
only worker paths that delete the job's artifacts. Retry diagnostics use the
job and attempt that produced them. See the capacity design and operating
procedure in `docs/PARALLEL_PROCESSING.md`.
A lost reply to staging publication can follow a successful commit. Only
remove staged files after the conditional staging abort actually succeeds.
Translate DB failures at direct admission before entering the document handler.
Keep parser failures within the existing format-specific error handling.

For an initial asynchronous Office document review, the original and the staged
job input can be two private links to one immutable inode. Always replace Office
and job artifacts atomically. Never truncate a published inode in place.
The job input link must match the verified upload bytes and the directory sync
must succeed before publishing the staging row. Cleanup removes only the owning
artifact's directory entry. Retries, confirmations and other uploads use their
existing independent artifact writes.

Basic Office can opt into a second independent native endpoint using
BASIC_RUNNER_SOCKET_2 and PARALLEL_BASIC_PROFILE_LIMIT=2. Retain the shared
two-native and memory budgets. Strict stays single-use and globally exclusive.
See docs/PARALLEL_PROCESSING.md for the explicit shared-lane and CPU settings.
