# jobs/ — durable jobs hot-path guide

Level-2 guide for the PostgreSQL-backed job system. Durable decisions and
contracts live in `docs/` — link, do not duplicate:
`docs/adr/0003-postgres-job-foundation.md`, `docs/ARCHITECTURE.md`, `docs/API.md`,
`docs/OPERATIONS.md`. Shared backend commands and safety rules are in `back/AGENTS.md`.

## Repository module map

`repository/` is a package. `__init__.py` is the stable facade: it re-exports
`JobRepository`, `JobQueueFullError`, `JobNotFoundError`,
`IllegalTransitionError`, `OWNERSHIP_LOST` (plus `ADMISSION_LOCK_KEY`) and
composes `JobRepository(RepositoryCore, StagingMixin, ClaimsMixin, LifecycleMixin)`.
Callers keep importing from `src.jobs.repository` / `.repository`; they must not
import submodules directly.

| Module | Owns |
| --- | --- |
| `_base.py` | error types, `ADMISSION_LOCK_KEY`, `_now`, `_affected`, `_row_to_job`, the typing-only `RepositoryBase` cross-mixin contract, and `RepositoryCore` (`__init__`, `_session`, `count_active`, `_db_now`, `_transition`, `dispose`, `ping`, `get`) |
| `staging.py` | `create_staging`, `publish_staging`, `abort_staging`, `touch_staging`, `recover_abandoned_staging`, `recover_expired_cancelling`, `reconcile_staging`, `create` |
| `claims.py` | `claim`, `claim_with_owner`, `renew_lease`, `report_progress`, `cancellation_requested`, `request_cancel`, `acknowledge_cancel` |
| `lifecycle.py` | `succeed`, `fail`, `cancel`, `expire_queued`, `expired_jobs`, `mark_terminal_retention`, `remove_expired` |

SQL, transaction boundaries and fencing predicates stay in the owning module;
cross-mixin calls resolve through `self` and the facade MRO. `RepositoryBase`
carries typing-only declarations so each mixin can be checked in isolation —
no runtime behaviour lives there.

## Substrate & schema

- PostgreSQL only (ADR-0003 supersedes ADR-0002's SQLite decision): `repository/` uses SQLAlchemy 2 sync + psycopg 3 and Alembic `0001_jobs`. **No SQLite fallback**, no `create_all()`. Integration tests need a real `TEST_DATABASE_URL`; without it the job tests skip.
- One shared `MetaData` (`schema.py`) backs the migration and the repository, so they cannot drift. The `jobs` table stores the owner's pseudonymous OIDC subject, opaque artifact ids and a safe `error_code` — no document text, keys, entity values, filenames or raw exception text in rows, logs or metrics.
- `owner_sub` is the stable OIDC owner for new user jobs. It stays nullable only for legacy rows created before `0004_job_ownership`; never backfill those rows to the first user. API reads and cancellation must pass `owner_sub` so another subject and an absent/ownerless id both produce `JobNotFoundError`. Cache fingerprints and active-job dedupe include the owner scope; don't re-enable cross-user result sharing without a reviewed isolation proof.
- Mask jobs store only the validated `masking_snapshot` in `processing_policy`. Its ID participates in admission deduplication and cache identity. Revalidate it before worker cache access and fail closed on stale or malformed policy. Text `result.json` includes the explicit selection so reload can reproduce manual choices. Keep profile names, descriptions and job policy out of status responses.
- `processing_lane` is `shared` by default; `processing_policy` contains only the bounded profile policy. The database reserves kinds for upcoming review and conversion workers, but the generic submit route exposes only kinds with implemented handlers. Keep Office review/batch ownership and artifact rules in `back/src/office/AGENTS.md`.
- `personal_queue.py` exposes an owner-scoped page across Office sessions and generic jobs. Only an authenticated owner can see a sanitized filename from private artifacts; never put it in SQL or logs. Terminal generic deletion revokes the row first and lets worker GC remove the artifacts. Bulk cleanup revokes a repeatable-read snapshot, cancels running work and reports pending file cleanup; it must not affect later work. Internal workflow jobs are never listed as generic results.
- State machine: `staging → queued → running → succeeded | failed | cancelled | expired`, plus `cancelling` for in-flight cancellation. `ALLOWED_TRANSITIONS` is enforced centrally in the repository; the DB CHECK only guards the status vocabulary. Terminal states may only go to `expired` (GC); nothing leaves `expired`.

## Enqueue & claim

- Atomic enqueue: `create_staging` inserts a `staging` row in a short transaction (counts `staging|queued|running|cancelling` as active; `JobQueueFullError` → 429; attaches to an identical active job by `cache_key`), then `publish_staging` moves `staging → queued` **only after** input/keys artifacts are durable; `abort_staging` moves to `failed` with idempotent cleanup. Staging rows are never claimable. A transaction-scoped PostgreSQL advisory lock (`ADMISSION_LOCK_KEY`) serialises dedupe read + global capacity check + insert: concurrent identical submissions attach to one job and the active limit cannot be exceeded; no file/stream work is held inside that transaction. Before any of this, `readiness.py::check_artifact_storage` verifies the spool (free bytes ≥ `JOBS_MIN_FREE_BYTES`, default 1 GiB + one write/remove probe) and raises typed `ArtifactStorageError` → HTTP 503 `artifact_storage_unavailable` with no row/artifact; `Worker.run()` runs the same gate before the poll loop. Worker-side transient job I/O failures still use the existing bounded retry policy.
- **Explicit backpressure:** `JOBS_MAX_ACTIVE` default 32 and `JOBS_CONCURRENCY` default 4 come from the measured RSS/latency budget (`docs/PERFORMANCE.md` §Concurrency and queue budget); config forbids `JOBS_MAX_ACTIVE <= JOBS_CONCURRENCY`. On overflow the **existing** Russian `queue_full` envelope + `X-Request-ID` is unchanged, but `errors.py::_error_headers` adds `Retry-After` (integer seconds from `JOBS_RETRY_AFTER_SECONDS`, default 45 = derived backlog drain time) for any 429 whose stable code is `queue_full`. No 500, no silent drop, no unbounded queue, no server-side retry; front proxies forward the header. Alert/dashboard thresholds (24 active, 4 running) must be updated together with those settings. A 1800.5 s soak at concurrency 4 completed 7,824 synthetic DOCX jobs with 0 failures and no unbounded growth in the Windows working-set proxy; container RSS on the target host remains an OPEN gate (`docs/PERFORMANCE.md`).
- Claim (`claim_with_owner`): one transaction reclaims expired leases (fresh token, `attempt += 1`, `worker_lost`/`attempts_exhausted`), then `SELECT … FOR UPDATE SKIP LOCKED` the oldest eligible `queued` row, sets `running`, and assigns a fresh `uuid4()` fencing token plus `worker_id`.
- One pooled engine, short sessions; never hold a transaction while masking/DOCX/ZIP/filesystem work runs. Ownership checks use PostgreSQL `clock_timestamp()` to avoid app-clock skew.

## Fencing, heartbeat, cancellation, failure

- Every mutation (`heartbeat`, phase, `succeed`, `fail`, `acknowledge_cancel`) is guarded by `worker_id + lease_token + lease_until > now` **and** an expected status in the same SQL statement, checked by affected-row count, so a stale worker cannot transition or publish anything. `fail()` returns the explicit `OWNERSHIP_LOST` outcome when the fenced update matches no row — never an ambiguous `failed` that would authorise cleanup/retry. `acknowledge_cancel()` returns `True` only when PostgreSQL confirms the terminal `cancelled` state. Cancellation and lease loss are separate exception paths: a lease-lost worker never deletes artifacts or acknowledges cancellation.
- Independent `Heartbeat` thread calls `renew_lease()` at `lease_seconds / 3` (floor 0.1 s) — lease/heartbeat timestamp only, never phase/progress; it keeps renewing while `cancelling` so cancellation is not misreported as ownership loss. A transient DB error is logged by exception **type** and retried; it does not kill the thread or mark ownership lost. `report_progress()` is the separate monotonic phase/progress operation: `PHASE_ORDER` plus progress within a phase, stale callbacks are ignored (`ok`), and outcomes are `ok` / `cancelled` / `OWNERSHIP_LOST`. `run()` polls via `_claim_safe()` / `_sweep_safe()`: a transient PostgreSQL outage (e.g. a database restart) yields an empty poll with bounded backoff instead of killing the worker (`test_jobs_worker.py::test_worker_poll_survives_transient_db_error`, `::test_heartbeat_survives_transient_db_error`). In-flight jobs are still recovered by lease expiry/fencing. `SIGTERM` stops new claims but keeps heartbeating in-flight jobs while they drain; forced termination is recovered by lease expiry with bounded attempts.
- `request_cancel` makes a `queued` job terminal immediately; a running job is only marked `cancelling` and the worker acknowledges at cooperative checkpoints (between windows) — never pretend a Python thread was killed. Cancelled jobs never publish a result.
- `worker.py::classify`: deterministic input/format/config errors (`invalid_input`, `invalid_keys`, `invalid_package`, …) are non-retryable; transient `dependency_unavailable`, `artifact_io`, `worker_lost`, `internal_error` get bounded retry with exponential backoff (`next_attempt_at`, `attempt < max_attempts`). Unexpected internal errors get at most one retry.

## TTL / GC

- Active jobs never expire. The TTL clock starts when the job reaches a terminal state (`succeed` / terminal `fail` set `result_expires_at = now + jobs_ttl_seconds`); `expired_jobs` sweeps only terminal rows past that deadline and `remove_expired` deletes rows after their artifacts are gone. GC never touches active rows.
- Queued jobs past their queue deadline transition to `expired` with `error_code = queue_timeout`. Failed/cancelled rows get a bounded retention before sweep.
- The worker also sweeps revoked and expired Office reviews. It cancels their
  owner-matched internal jobs, waits for running jobs to become terminal, then
  removes their job and review artifacts before purging the ledger row.

## Artifacts & cache ownership

- In `api.py`, use the generic ZIP route only for `ALLOWED_JOB_KINDS`. Internal
  workflow results must have no generic `result_url` and return 404 on direct
  download, even for the owner. Cover new exports with dedicated tests.
- Private `jobs-data` volume; `storage.py::ArtifactStore` owns `<jobs_dir>/<job_id>.input|.keys` and **attempt-scoped** `<job_id>.result.<lease_token>` results. Result keys are generated by the backend from the canonical job id + uuid4 fencing token, validated by regex + realpath containment, and stored in `jobs.result_artifact`. A stale worker writing its own attempt key can never overwrite a newer result; `delete_attempt_artifacts(job_id, keep_key=...)` removes unreferenced attempts. The result endpoint reads ONLY the key referenced by the succeeded row (legacy `result` suffix still accepted for old rows).
- The `cache/` package owns Valkey: `keys.py` builds the versioned HMAC-SHA256 key `docmasker:result:v{N}:{operation}:{HMAC}` over a canonical fingerprint of exact input/keys bytes, normalized output name, owner subject and every version/digest that can change output (`MASKING_RULESET_VERSION`, `MASKING_CONFIG_DIGEST`, `RESULT_MANIFEST_VERSION`, `KEYS_FORMAT_VERSION`, `DOCX_TRANSFORMER_VERSION`, `CACHE_NAMESPACE_VERSION`). **Bump these whenever output semantics change** or stale results will be served. The canonical snapshot digest is always included even when `MASKING_CONFIG_DIGEST` is pinned manually, so a config-file edit can never be hidden by that setting (`CACHE_KEY_SCHEMA_VERSION=2`).
- Valkey stores only compact artifact references (immutable, hash-verified blobs in the private `cache/` spool); missing/corrupt artifact or invalid artifact id = miss + eviction, outage = miss, never 500. Writes happen **only after** the fenced `succeeded` transition — failed/cancelled jobs never populate the cache. Dedupe identical active jobs in PostgreSQL (`create_staging`), not a Valkey lock. Never log the fingerprint, full key, inputs or keys.
- Cache-artifact GC is age-based and conservative: worker sweeps every `CACHE_GC_INTERVAL_SECONDS` and collects files older than `max(CACHE_TTL_SECONDS, 24 h) + 1 h`. Reuse (hit or re-publish) refreshes mtime before key publication; the publisher verifies the file after `SET`; selection reads metadata only, re-checks mtime under a shared lock before unlink, and is dry-run testable. Valkey TTL/LRU eviction alone never deletes a file. Safe aggregates: `dm_cache_gc_*` and `dm_cache_operations_total{operation="gc"}` (worker/backend Prometheus exposition).
- Large artifacts stay off the heap: `CacheArtifactStore.publish_from_path`/`copy_to` stream and hash-verify by path, `ResultCache.put_from_path`/`get_to_path` exchange files instead of bytes, file jobs publish attempt-scoped results with `ArtifactStore.write_result_from_path()`, and `run_one()` builds the result ZIP with `masking.archives.write_archive_to_path()` (file-valued entries copied by chunks). Manifests reuse the already streamed input digest/size; temporary transform/result files are deleted in `run_one()`'s `finally`. The browser still holds a full result Blob (documented, not streaming).

## Required tests

`test_jobs_*.py` (`test_jobs_store.py`, `test_jobs_worker.py`, `test_jobs_api.py`,
`test_jobs_routing.py`), `test_cache.py`, `test_executor.py`, `test_uploads.py`,
`test_settings_validation.py`, `test_storage_readiness.py` (typed 503, full/read-only
disk simulation, no staging/claim). Cross-field settings validation: positive limits/TTLs/timeouts,
PostgreSQL-only URL, lease > heartbeat/DB-connect timeout, concurrency ≤ pool capacity,
sync thresholds ≤ hard limits, cache secret when enabled — never relax these to silent
zero/negative values. Failure-injection tests cover stale fencing, cancellation without
publication, long jobs across lease intervals, queue-full staging cleanup and active-row retention.
