# Operations

This is the canonical home for startup order, migrations, backup/restore,
probes, TTL/GC, worker drain and failure runbooks. Compose/ports/volume
invariants stay in `infra/AGENTS.md`; backend and job hot-path rules in
`back/AGENTS.md` and `back/src/jobs/AGENTS.md`; HTTP probes in `docs/API.md`;
security boundary in `docs/SECURITY.md`; verification commands in
`docs/TESTING.md`. Deferred operational work is in `TODO.md`, "Old stage 6 (deferred)".

## 1. Startup order (mandatory, ReportCollector pattern)

PostgreSQL and Valkey are **not** part of the app profiles and are not pulled
in by `depends_on`. The application expects an already-provisioned data stand;
schema creation is an explicit step, never a startup race
(`infra/AGENTS.md`, `docs/WORKFLOW.md`, `justfile`).

From the repository root, in this order:

```sh
cp .env.example .env          # once; root is the single source of settings
just deps                     # uv sync (back) + bun install (front)
just db-stand                 # docker compose up -d --wait postgres valkey
just seed                     # Alembic 0001_jobs + verify the jobs table (idempotent)
just dev                      # or: just prod
```

`just seed` runs on the host using `POSTGRES_HOST`/`POSTGRES_PORT` from `.env`
(localhost:15433). Compose overrides `DATABASE_URL` with
`POSTGRES_HOST_DOCKER` (the compose service name) for `back`/`worker`, following
ReportCollector — there is no need to rewrite `.env` between host and container
runs. `POSTGRES_PASSWORD` is read from the same components in both places.

- `just dev` starts `back-dev`, `dm-worker-dev`, `dm-front-dev` with
  `develop.watch` hot-reload; `just prod` starts `dm-back`, `dm-worker`,
  `dm-front`. Sync a running dev stack by restarting with `just dev`
  (compose `--watch`), never `docker cp`.
- Ports come from `.env`: front **5001**, backend **8001**; 5000/8000 belong to
  ReportCollector and must not be reused. Prod publishes the backend on
  loopback only; the browser always goes through the Next proxy.
- Configuration changes (including `exceptions.yaml`) require a restart:
  there is no hot reload (`back/src/masking/AGENTS.md`).
- There are no host-run server recipes in the `justfile` (`just back` /
  `just front` are commented out). Host runs need Granian directly and the
  `justfile`-exported `UV_SYSTEM_CERTS` / `NODE_OPTIONS` for corporate CAs
  (`docs/WORKFLOW.md`).

### PDF upload envelope

The masking PDF file limit remains 25 MiB, counted by the backend from actual
bytes; its multipart envelope requires at least 32 MiB. Shared recovery has a
separate envelope: up to 128 MiB PDF/ZIP plus 16 MiB pixel YAML. Next's
`experimental.proxyClientMaxBodySize` is 150 MiB to retain that complete body.
An ingress that exposes this recovery path must allow its envelope too
(`client_max_body_size 150m;`); the older `32m` masking setting alone cannot
carry the largest recovery pair. Review memory before deployment: this frontend
body buffer is additional to native-child RSS. This local change does not
configure or verify a production ingress.
Next's default 10 MiB proxy buffer can truncate requests;
raising only the Nginx limit is insufficient. Neither setting raises the
backend's page, pixel, processing-time or concurrent-job limits.

Back up the affected site file, run `nginx -t`, then gracefully reload Nginx.
Keep shared listeners, TLS and other sites unchanged. Private hostnames and
deployment configuration stay outside the public repository. Preserve private
configuration file ownership as well as mode when staging a release.

Verify through the public HTTPS origin and the auth proxy using synthetic
12 MiB and exactly 25 MiB PDFs; compare the returned source SHA-256 with the
uploaded bytes. A file one byte over 25 MiB must return application JSON
`pdf_upload_limit` / 413, not ingress HTML. Run the browser regression:
`AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=<origin> E2E_BASE_URL=<origin>
bun run --cwd front test:e2e --project=smoke e2e/pdf-upload.smoke.spec.ts`.
An unrecognized proxy 413 must not be presented as proof that the PDF exceeds
the application limit.

## 1.1 Telegram sign-in and first-login approval

Telegram sign-in is configured only for an HTTPS production origin:

1. In BotFather, use `/setdomain` for the bot and enter the bare domain
   `<host>` (for example `app.example.com`). No Telegram Client ID or
   Client Secret is required.
2. Set `TELEGRAM_ADMIN_ID` to the administrator's numeric Telegram ID. The
   admin must open the bot and send `/start` once so Telegram permits the bot
   to send private approval messages.
3. To receive a second notification by email, set `ADMIN_NOTIFICATION_EMAIL`,
   `SMTP_HOST`, `SMTP_PORT`, and `SMTP_FROM` in the root `.env`. If the server
   requires SMTP authentication, also set `SMTP_USER` and `SMTP_PASSWORD`.
   Port 465 uses implicit TLS; other ports require STARTTLS. The email contains
   the Telegram username/ID and tells the administrator to make the decision
   using the bot's approval buttons. Without SMTP settings, Telegram approval
   continues and the login page indicates that email notification is not set up.
4. Set a new Bot API token, random `TELEGRAM_WEBHOOK_SECRET`, shared
   `AUTH_BRIDGE_SECRET`, and random `AUTH_SESSION_SECRET`. Never place these in
   a browser variable or paste them into source control/chat.
5. Register `https://<host>/api/auth/telegram/webhook` with the bot's
   `setWebhook` method, passing the exact `TELEGRAM_WEBHOOK_SECRET` as
   `secret_token` and limiting `allowed_updates` to `callback_query`.
6. Run `just migrate` before app startup to create `auth_accounts`. The first
   Widget login remains pending until the admin approves/rejects the inline bot
   prompt; after approval the user signs in again. Approved IDs persist in
   PostgreSQL.

The reverse proxy must suppress access logging for the OIDC callback path so
short-lived authorization codes and state values are not written to logs.

### Temporary public test entry

The private deployment can explicitly set `AUTH_ACCESS_MODE=temporary` on the
frontend. The existing welcome page keeps its artwork and test-data notice but
shows one «Войти» button, without Telegram, identity collection or approval.
This is open test access, not user authentication. Clicking the same-origin
form creates an anonymous HttpOnly visitor cookie and redirects to the public
`AUTH_APP_ORIGIN`; logout clears it and returns to the welcome page.

Temporary entry also requires a random `AUTH_SESSION_SECRET` of at least 32
characters in the gitignored root `.env`. A 303 alone does not prove successful
entry: verify the redirect targets the application root and sets the visitor
cookie. `/login?error=setup` without a cookie means configuration is incomplete.
Apply local configuration through the normal `just dev` restart; never copy
secrets into source files or the running container.

Keep the existing HTTPS origin and session secret, bot configuration and
approval database intact. Recreate only the frontend with
`AUTH_ACCESS_MODE=telegram` (or remove the override) to restore the existing
Telegram screen. Temporary visitor cookies immediately stop being accepted;
approved Telegram accounts remain available. Do not modify shared Nginx
listeners or downgrade working TLS to enable this mode.

## 2. Migrations and schema

- `just migrate` — `uv run --directory back alembic upgrade head`; applies
  migrations without seeding.
- `just revision "msg"` — `uv run --directory back alembic revision --autogenerate -m "msg"`.
- Migration chain: `back/migrations/versions/0001_jobs.py` creates the `jobs`
  table (statuses, lease/fencing columns, TTL deadlines, opaque artifact ids,
  safe `error_code`); the shared metadata in `back/src/jobs/schema.py` backs
  both the model and the migration. No `create_all()`, no SQLite fallback
  (ADR-0003, `back/src/jobs/AGENTS.md`).
- Migrations are an explicit deployment/CI step: CI migrates an empty database
  (`uv run --no-sync alembic upgrade head` in `.github/workflows/ci.yaml`) and
  the isolated prod-image stack (`docker compose -f infra/compose.ci.yaml exec
  -T back alembic upgrade head`, then `restart worker`).
- Empty-DB migration is verified in CI. Migrating retained live data is **not**
  exercised: the recorded baseline had zero rows in the old SQLite `jobs` table
  (`docs/IMPLEMENTATION_BASELINE.md`), so the approved path was a documented
  quiesce/reset, not a data migration (ADR-0003 §Migration notes).

## 3. Volumes, backup and restore

| Volume | Name | Contents | Backup? |
|---|---|---|---|
| PostgreSQL data | `dm-postgres-data` (declared in `infra/compose.db.yaml`) | Authoritative job state, leases, attempts, artifact references | **Yes** |
| Job artifacts | `dm-jobs-data` (declared in `compose.yaml`) | Id-keyed staged inputs/keys, results and the cache spool, shared by `back`/`worker` | **Yes, consistent with the DB** |
| Valkey | none (no persistence, `appendonly no`, `maxmemory 256mb`, `allkeys-lru`) | Disposable cache index only | **No** |

A PostgreSQL dump without its referenced artifacts is not a recovery point, and
an artifact copy without the matching DB rows is not one either
(ADR-0003 §Migration/backup notes, Brief §2.4).

**Consistent backup procedure:**

1. Stop writers: `docker compose --profile prod stop worker back front`
   (use `--profile dev` with the dev service names for a dev stand). Wait until
   no active jobs remain — `GET /metrics` `active_jobs` should be `0`, or query
   the `jobs` table. Do not back up mid-publication.
2. Dump PostgreSQL (credentials come from the root `.env`; example uses the
   template values):
   `docker compose exec -T postgres pg_dump -U dm -d docmasker -Fc > dm-postgres.dump`
3. Copy the artifact spool:
   `docker compose cp back:/app/jobs ./dm-jobs-data-backup`
   (for the dev stack use `back-dev`).
4. Back up the private configuration securely:
   `back/config/masking/exceptions.yaml` and the lexicons under
   `back/config/masking/lexicons/` (the latter are committed, the former is not).
5. Resume the stack: `just prod` or `just dev`.

**Restore:** restore configuration, then the **database first, artifacts
second**:

```sh
docker compose exec -T postgres pg_restore -U dm -d docmasker --clean --if-exists < dm-postgres.dump
docker compose cp ./dm-jobs-data-backup/. back:/app/jobs
just prod
```

After restore, check that every `input_artifact` / `keys_artifact` /
`result_artifact` reference resolves to a file in `/app/jobs` and that
`GET /ready` returns `200`. Valkey needs no restore: restart/flush it and let
the cache rebuild (`docs/SECURITY.md` §3).

Rehearse with one active and one expired synthetic result. The owner must
download the active result with matching bytes and the expired result must
receive a refusal even if the restored spool still contains its file. Run
the worker cleanup and check that the expired metadata and files are gone.
Never reset expiration timestamps when restoring a snapshot.

**Historic quiesce/reset note:** before the PostgreSQL migration, the recorded
dev volume held a 20 KB SQLite file with **0 rows** and no staged artifacts.
The approved procedure was to quiesce with `docker compose --profile dev down`,
keep `dm-jobs-data` as a backup until PostgreSQL was verified, and only then
remove the obsolete volume with an explicit `down --volumes` on the new stack —
never a blind `rm` (`docs/IMPLEMENTATION_BASELINE.md`, ADR-0003). Today
`dm-jobs-data` is the **live artifact spool** and must be backed up, not deleted.

## 4. Probes and metrics

- **`GET /health` — liveness.** Always `200 {"status":"ok"}` after the API has
  completed detector warm-up. Startup constructs and exercises the thread-local
  detector in every bounded CPU-pool thread with a fixed synthetic sample. This
  is what the Compose healthchecks actually call
  (`compose.yaml`: `dm-back` and `dm-front`; `infra/compose.db.yaml`: PostgreSQL
  and Valkey). Front liveness is the Next route `/api/health`
  (`front/e2e/health.spec.ts`).
- **`GET /ready` — readiness.** Checks PostgreSQL via the repository `ping`
  and that the immutable masking config is loaded: `200 {"status":"ready",
  "labels":6}` or `503 {"status":"not_ready", "reason":"Хранилище заданий
  недоступно."}` (`back/src/main.py`, `docs/API.md` §`GET /ready`). A DB failure
  logs only the exception type. **Do not claim Compose/CI healthchecks use
  `/ready`** — wiring it (and a front readiness route) is deferred stage 6
  (`infra/AGENTS.md`, `TODO.md`).
- **`GET /metrics` — coarse safe counters only**, e.g.
  `{"active_jobs":0,"cache":{"hits":3,"misses":1,"writes":1,"failures":0,"evictions":0}}`.
  A DB outage degrades to `active_jobs: null` and a cache outage to zeroed
  counters; neither returns 500 (`back/src/main.py`,
  `test_readiness.py::test_metrics_are_coarse_and_db_outage_degrades`).
  No ids, inputs, keys or key names are exposed (`docs/SECURITY.md`).
- Full metrics (latency, queue depth/age, lease losses, retries, job durations,
  DB pool saturation) and structured JSON logs remain deferred (`TODO.md`).

## 5. Job lifecycle operations

- **Queue limits:** `JOBS_MAX_ACTIVE` counts `staging|queued|running|cancelling` per lane;
  over capacity returns 429 and leaves no staging row (`back/src/jobs/AGENTS.md`,
  `test_jobs_store.py::test_queue_full_leaves_no_staging_row`,
  `test_jobs_api.py::test_queue_full_returns_429`).
- **Leases/fencing:** every claim gets a fresh `uuid4()` token and `worker_id`;
  all mutations are ownership-guarded. A heartbeat thread renews the lease at
  `JOBS_LEASE_SECONDS / 3` independently of the blocking masking work. A stale
  worker cannot publish a result; expired leases are reclaimed with a new token
  and incremented attempt until `JOBS_MAX_ATTEMPTS`
  (`back/src/jobs/AGENTS.md`, `back/src/jobs/worker.py`).
- **TTL/GC:** active jobs are never swept. The TTL clock starts on a terminal
  transition (`JOBS_TTL_SECONDS`, default 3600); `expired_jobs` selects only
  terminal rows, deletes artifacts first and then removes rows. Queued jobs
  past their deadline become `expired` with `error_code=queue_timeout`.
  Failed/cancelled rows have bounded retention
  (`test_jobs_store.py::test_active_jobs_are_never_swept`,
  `::test_result_ttl_starts_on_completion`).
- **Cancellation:** `DELETE /api/jobs/{id}` makes a queued job terminal
  immediately; for a running job it sets `cancelling` and the worker
  acknowledges at cooperative checkpoints. A cancelled job publishes neither
  result nor cache entry. Client-side abort only stops polling
  (`docs/API.md`, `front/AGENTS.md`).
- **Worker drain:** on SIGTERM the worker stops claiming new jobs but keeps
  heartbeating in-flight jobs while its pool drains with
  `shutdown(wait=True, cancel_futures=False)` — it never pretends a Python
  thread was killed (`back/src/jobs/worker.py`, `WORKER_SHUTDOWN_GRACE_SECONDS=30`
  in `.env.example`). Forced termination is recovered by lease expiry.
  Compose currently has no explicit `stop_grace_period`; tuning it and a live
  restart drill are `TODO.md` items.

## 6. Runbooks

Each entry lists symptoms, cheap checks and the safe action. Escalate anything
involving real PII or credentials to the maintainer; never paste input text,
keys or exception messages into tickets or chat.

### PostgreSQL unavailable

- **Symptoms:** `/ready` returns 503 with the fixed Russian reason; `/metrics`
  shows `active_jobs: null`; job submissions/status return a safe bounded error,
  not a hung request.
- **Checks:** `docker compose ps postgres`, compose healthcheck,
  `GET /ready`; inspect only the exception *type* in logs.
- **Action:** restore the stand with `just db-stand` (waits for health), verify
  `just seed` / `just migrate`, then restart the app stack (`just prod` or
  `just dev`). Jobs left `running` are reclaimed by lease expiry with bounded
  attempts; do not manually edit rows. A PostgreSQL restart no longer kills the worker: poll/heartbeat DB errors are caught and retried (Worker._claim_safe / Heartbeat._run, Phase 8 stress finding), so the worker stays up and lease fencing recovers in-flight jobs. If data is missing, follow §3 restore.

### Valkey unavailable / corrupt cache

- **Symptoms:** `/metrics` cache counters are zeroed or failures rise, but
  mask/unmask still work; no 500s.
- **Checks:** `docker compose ps valkey`, its healthcheck; confirm
  `CACHE_ENABLED` / `CACHE_KEY_SECRET` unchanged.
- **Action:** `docker compose restart valkey`. Flushing the cache is safe
  (`docker compose exec valkey valkey-cli -a "$VALKEY_PASSWORD" FLUSHDB`) — it
  is disposable and will rebuild. A missing/corrupt artifact is treated as a
  cache miss and evicted (`back/src/jobs/cache.py`). Keep the version settings
  unchanged unless output semantics actually changed.

### Disk / artifact volume full

- **Symptoms:** failed artifact publication, job failures with a safe
  `artifact_io`/internal code, worker errors by type only, container write
  errors.
- **Checks:** host filesystem usage, `docker system df -v`, volume usage for
  `dm-jobs-data`; confirm TTL sweeps are running.
- **Action:** stop claims first (`docker compose stop worker`), let/free disk
  space by archiving old **terminal** artifacts through the normal TTL/GC or a
  consistent backup (§3) — never delete `<job_id>.*` files for active jobs.
  Restart with `just prod`/`just dev` and verify `GET /metrics` and a test job.

### Stuck, cancelled or expired job

- **Checks:** `GET /api/jobs/{id}` (`status`, `phase`, `attempt`,
  `cancel_requested`, safe `error_code`); `GET /metrics` active count.
- **Action:** `DELETE /api/jobs/{id}` requests cancellation — polling stops
  only locally, the server acknowledges at a checkpoint. A lease-expired job is
  reclaimed by another worker or fails at `JOBS_MAX_ATTEMPTS`. An expired result
  returns 404; resubmit. Do not touch DB rows or spool files by hand.

### Corrupt/hostile DOCX

- **Symptoms:** 413/415 from upload validation or 422 from the OPC/XML
  transformer, with a fixed Russian `detail` and a stable error code
  (`invalid_package`, `zip_bomb`, `encrypted_package`, `unsafe_xml`,
  `unsupported_package`, …).
- **Action:** this is the intended fail-closed behavior; ask the submitter for a
  valid file. There is no partial-result mode and no cache entry to clean.
  Response bodies must never be widened with filenames or exception text
  (`docs/SECURITY.md` §2).

### Worker crash / restart

- **Symptoms:** worker container restarted or exited; jobs stay `running`
  briefly until lease expiry; no duplicate result publication.
- **Checks:** `docker compose ps worker`, `GET /metrics`, job statuses;
  `back/src/jobs/worker.py` drain and heartbeat logs.
- **Action:** `docker compose restart worker` (or `just prod`/`just dev` to
  rebuild). Lease recovery reassigns work with a fresh fencing token. Verify
  a round-trip job after restart. Live crash/restart stress on target hardware
  is still TODO — do not claim it was exercised here.

### Migration failure

- **Action:** stop writes to the app stack, inspect `alembic current` and the
  migration in `back/migrations/versions/`; do not delete volumes or downgrade
  blindly. If a restore is needed, follow §3 and re-run `just migrate`. Never
  let multiple API replicas race to migrate at startup (ADR-0003, Brief §2.2).

### Log handling

- Container logs are plain text today (`back/src/main.py` basicConfig); capture
  with `docker compose logs --no-color` (CI uploads them as an artifact). Do
  not paste them into public channels — they can contain opaque ids and safe
  codes, and must never contain PII. Rotation/retention and structured logs
  with correlation ids are `TODO.md`, "Old stage 6 (deferred)" (`docs/SECURITY.md` §2).

## 7. Not yet operationalised (TODO, stage 6)

Reverse-proxy/TLS/auth example and rate limits; container hardening and
internal-only backend network; `/ready` and front readiness wired into
healthchecks; full metrics and structured logs; log rotation; `stop_grace_period`
tuning and a live SIGTERM drill; clean-install/prod-image verification and job
lifecycle stress on target hardware (`TODO.md`, `docs/TESTING.md`). Branch
protection / the `CI required` check is a GitHub repository setting — the
repository only documents the checklist (`docs/WORKFLOW.md`).

## Ownership migration (not a deployment authorization)

Before a separately approved rollout, apply migration 0007, configure the same
AUTH_BRIDGE_SECRET/AUTH_ACCESS_MODE in BFF/backend, and require re-entry for old
cookies. Legacy unowned artifacts fail closed and expire; never guess ownership.
Validate ingress `no-store`, callback query-log suppression, TLS, private DB/spool
permissions, backup retention and parser isolation in the actual deployment.
The local audit did not contact or change production. See `SECURITY.md`.

## Optional Office stage isolation (not rollout authorization)

Use the explicitly selected `infra/compose.office.yaml` overlay only after
separate stage acceptance. Build `office-runner`, initialize its two private
key volumes with the one-shot `office-key-init` service, retain an independent
offline backup, and explicitly apply migrations 0009/0010 before enabling any
flag. Never regenerate keys on startup. The parser mounts only its scratch
volume; key-bearing API/workers mount key volumes read-only. The ordinary
Compose profiles keep all new flags off. The common Office picker reads import
flags from the server. Legacy picker build arguments require a frontend rebuild.

Verify Linux Landlock ABI >= 6 and the container's actual filesystem, seccomp,
UID, volume permissions and resource limits on the intended host before
enablement. On Docker Desktop use the baked Office source and masking config
from the image. Read-only host bind mounts over those paths can fail at import
time even with a healthy socket. Verify a synthetic review after starting the
image. The local Docker acceptance is not evidence about a production
kernel or its backup policy. Canonical flags, key recovery and support matrix:
[Office stages](OFFICE_STAGES.md).

### Unified release source and runtime roles

The unified working branch is based on the verified c6ad France source snapshots,
with native Office DOCX pagination/customXML fixes reconciled into shared source.
Archived parser-runner and frozen RTF Stage 4 prototypes are excluded. PDF page
rotation is specified in `PDF_PAGE_ROTATION.ru.md`. Preserve the previous images
and container configuration before an atomic application-only switch; test the
three profiles on separate PostgreSQL/spool/network with loopback ingress first.

For database hardening, retain a private ownership/ACL dump and bootstrap access.
Provision runtime/migrator logins without administrative flags, run the two SQL
scripts as described in SECURITY.md, and verify normal sessions/jobs/deletion
under runtime credentials. Record effective role capability booleans without
logging connection strings. Runtime config must contain only runtime credentials.
Rollback restores the application container configuration and the captured ACLs;
it must not replace the database volume or alter neighboring services.

The application Compose anchor requires `POSTGRES_RUNTIME_PASSWORD` for the fixed
`docmasker_runtime` login. PostgreSQL bootstrap still uses `POSTGRES_PASSWORD`.
The application containers override bootstrap/migrator password variables with
empty values; frontend also clears DATABASE_URL and the runtime password.
Provision the two roles and grants before starting a fresh application stack.
The host migration command receives the migrator DATABASE_URL only for that
operator invocation. Never point application services at the bootstrap URL.
