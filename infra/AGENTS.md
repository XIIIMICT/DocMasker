# infra/ — deployment agent guide

Compose, ports, volumes and CI invariants — a level-2 guide. Root `AGENTS.md`
is the entry point; durable detail lives in `docs/ARCHITECTURE.md`,
`docs/WORKFLOW.md`, `docs/OPERATIONS.md`, `docs/SECURITY.md`, `docs/TESTING.md`.

## Compose layout

- `compose.yaml` (name `docmasker`) has profiles `prod` and `dev` for the
  **application only**: `back`, `worker`, `front` / `back-dev`, `worker-dev`,
  `front-dev` (dev built with `develop.watch` syncing `back/src` and `front/src`).
- PostgreSQL and Valkey are **not** part of those profiles and are not pulled
  in by `depends_on`. They live in `infra/compose.db.yaml` (included from
  `compose.yaml`) and are started explicitly with `just db-stand` — the same
  pattern as ReportCollector. Backend `DATABASE_URL`/`VALKEY_URL` point to the
  compose service names on the private networks; seed/migrate from the host
  reach PostgreSQL via loopback `${POSTGRES_PORT:-15433}`.
- `just dev` / `just prod` therefore require a running stand:
  `just db-stand` then `just seed` (applies Alembic `0001_jobs` and verifies
  the `jobs` table) before starting the app. `just migrate` applies migrations
  without seeding; `just revision "msg"` creates an Alembic revision.
- `infra/compose.ci.yaml` is the isolated CI stack: back **18001**, front
  **15001** (loopback-only); postgres/valkey are **private** (no published
  ports), never load the developer's `.env`, and the `jobs-data` volume is
  mounted into `back` and `worker`. CI boots `back worker front` with
  `--wait --wait-timeout 180` after the infra healthchecks pass.
- Two private volumes: `postgres-data` (`dm-postgres-data`) holds the
  authoritative job state and **must be backed up**; `jobs-data`
  (`dm-jobs-data`) holds id-keyed input/result artifacts (`JOBS_DIR=/app/jobs`),
  shared by `back` and `worker` only. Neither is published. PostgreSQL does
  **not** make local files distributed — multi-host workers need a shared or
  object-storage adapter (out of scope). `back/Dockerfile` creates `/app/jobs`
  owned by `appuser`.

## Ports & env

- Ports come from the root `.env`, single source: `FRONT_PORT=5001`,
  `BACKEND_PORT=8001` — mandatory (`:?`), spread into Dockerfile ARGs, port
  publishing and healthchecks. 5000/8000 are occupied by ReportCollector —
  do not reuse.
- Prod `back` publishes `127.0.0.1:${BACKEND_PORT}:${BACKEND_PORT}`
  (loopback-only; the browser must go through the front proxy).
  `BACKEND_INTERNAL_URL` is derived from the compose service name +
  `BACKEND_PORT`; the browser calls only its own origin (no CORS).
- SMTP notification settings are needed only by `front`; Compose explicitly
  blanks `ADMIN_NOTIFICATION_EMAIL` and `SMTP_*` in backend and worker
  containers. Keep SMTP credentials out of browser variables and APIs.
- PostgreSQL host/port are split exactly like ReportCollector: `.env` keeps
  `POSTGRES_HOST=localhost` + `POSTGRES_PORT=15433` for **host-side** scripts
  (`just seed`, migrations, local backend), while compose overrides
  `DATABASE_URL` with `POSTGRES_HOST_DOCKER` (default `postgres`, the compose
  service name) via the shared `x-db-env` anchor — also mounted into both
  worker variants. `DATABASE_URL` is optional (CI sets it). Never rewrite
  docker host values in `.env` just to seed. `POSTGRES_USER/PASSWORD/DB`,
  `DB_POOL_SIZE`,
  `DB_MAX_OVERFLOW`, `DB_CONNECT_TIMEOUT_SECONDS`, `VALKEY_URL`,
  `VALKEY_PASSWORD` (Valkey runs with `--requirepass`; prod `back`/`worker`
  get the password via `VALKEY_URL`), `CACHE_ENABLED`, `CACHE_KEY_SECRET`
  (stable HMAC secret ≥16 chars; startup fails without it when caching is
  on), `CACHE_TTL_SECONDS`, `CACHE_NAMESPACE_VERSION`, `CACHE_MAX_ENTRIES`,
  `CACHE_MAX_MEMORY_MB`, `MASKING_RULESET_VERSION`,
  `RESULT_MANIFEST_VERSION`, `MASKING_CONFIG_DIGEST`, `KEYS_FORMAT_VERSION`,
  `DOCX_TRANSFORMER_VERSION`, `WORKER_SHUTDOWN_GRACE_SECONDS`.
  Production startup fails clearly when credentials are missing (`:?` in
  compose). Valkey stays private to the internal network.
- Phase 4 config: `MASKING_CONFIG_DIR=/app/config/masking` (default in the
  image), `MASKING_CONFIG_DIGEST=auto` (computed from the loaded snapshot).
  `back/config/masking/` is copied into the image **except** the private
  `exceptions.yaml` (`back/.dockerignore`); compose mounts
  `./back/config/masking/exceptions.yaml` read-only into `back`/`worker` in
  prod and dev. CI uses the synthetic `exceptions.example.yaml` fallback.
  No hot reload: restart to pick up config changes.
- Job thresholds/limits in `.env.example`: `SYNC_MAX_TEXT_CHARS`,
  `SYNC_MAX_DOCX_BYTES`, `SYNC_MAX_DOCX_PARAGRAPHS`, `JOBS_MAX_ACTIVE`,
  `JOBS_CONCURRENCY`, `JOBS_MAX_ATTEMPTS`, `JOBS_LEASE_SECONDS`,
  `JOBS_POLL_SECONDS`, `JOBS_TTL_SECONDS`, `UPLOAD_MAX_MB`,
  `MAX_TEXT_CHARS`, `MAX_KEYS_CHARS`.

## Health & lifecycle

Site ingress and Next auth-proxy upload envelopes must agree with the backend
PDF limit; see `docs/OPERATIONS.md`, "PDF upload envelope", for validation and
the boundary-size browser regression. Keep private site configuration outside
Git and preserve shared ingress services.

The OCR text-check helper requires the local Hunspell binary and the pinned
dictionary under `back/config/ocr/`. Both application image and backend CI
install the binary. Copy the dictionary/license with the existing config tree;
never fetch a dictionary during a document request. Its contract and limits are
owned by `docs/OCR_TEXT_REVIEW.md`.

- Backend `GET /health` is a simple liveness probe (`{"status":"ok"}`, no
  model to load); front `/api/health` is a Next route. Phase 6 added
  `GET /ready` (PostgreSQL check, 503 when down) and `GET /metrics` (coarse
  counters without PII) on the backend — but **wiring them into compose/CI
  healthchecks and a front readiness route is still part of the deferred
  observability stage 6**; do not claim the healthchecks use `/ready`.
  Worker drains its pool on SIGTERM (see `jobs/worker.py`).
- `--reload-ignore-dirs logs,jobs` in the dev Dockerfile is required: Granian
  watches `/app/jobs` and the artifact spool changes on every job write.
  Restart the dev stack with `just dev` (compose `--watch`), never `docker cp`.
- `back`/`worker` do **not** depend on the database containers; they expect an
  already-provisioned PostgreSQL/Valkey stand (`just db-stand`). Alembic
  migrations are an explicit step (`just seed` / `just migrate`), never a
  startup race. CI uses its own isolated stack with its own healthchecks and
  applies migrations explicitly.

## Containers & TLS

- Back image is Alpine, runs as `appuser` (non-root). Front prod image runs as
  the image's `node` user with `--chown=node:node` copies.
- Dependency installation in both Dockerfiles uses normal TLS certificate
  verification and frozen lockfiles. If an approved corporate proxy requires
  a private CA, configure trust on the build worker as described in
  `docs/SECURITY.md`.
- Container hardening (`read_only`, `tmpfs`, `cap_drop`, `no-new-privileges`,
  `pids_limit`, resource limits), reverse-proxy/TLS/auth guidance and
  observability are **deferred** — see `TODO.md`.

## CI

- `.github/workflows/ci.yaml` triggers on push/PR to `main`/`dev`. Jobs:
  `config` (actionlint + compose config), `back` (ruff/ty/pytest ≥80%
  branch coverage), `front` (typecheck/lint/format/unit + 65% line-coverage
  gate via `front/scripts/check-coverage.mjs`), `production` (needs
  config+back+front, builds prod images, boots back+worker+front, asserts the
  smoke test list, runs Playwright `smoke` and `xlsx-review`), `required` (aggregate gate).
- CI enables the palette switch. The host Playwright step supplies the synthetic
  PDF path per `docs/TESTING.md`. No application volume is needed for it.
- Branch protection / required check `CI required` is configured in **GitHub
  repository settings** — the repo cannot enable it; keep the checklist in
  `TODO.md`, never claim it is active.
- `docker compose --profile prod --profile dev config --quiet` and
  `docker compose -f infra/compose.ci.yaml config --quiet` must stay green;
  actionlint via `rhysd/actionlint:1.7.7` must pass after workflow edits.

- The local PDF MVP adds Tesseract and checksum-verified `tessdata_fast`
  rus/eng/osd assets to the backend image. Paddle is comparison-only, outside
  production dependencies. No PDF deployment is authorized by implementing
  or testing the image. Runtime limits and reproducible benchmark setup are
  specified in `docs/PDF_OCR_MVP.md`.

## Local security audit integration

The optional `infra/compose.office.yaml` overlay adds a no-network Linux
parser service. Legacy v1 key mounts and strict single-use workers require their respective optional overlays. Do not mount application
credentials or master keys into `office-runner`. Flags remain off by default;
initialization and migrations are explicit. Stage acceptance, key backup and
OS prerequisites are specified in `docs/OFFICE_STAGES.md`.

Migration 0007 and shared bridge/provider configuration are required before
serving documents. CI temporary entry uses explicit synthetic-only credentials;
never reuse them in deployment. Docker contexts exclude dotenv secrets. Migration,
retention and remaining sandbox/TLS risks are canonical in `docs/SECURITY.md`.

The Office image needs local rus+eng Tesseract for Stage 3 inline RTF
rasters. Keep the amd64 Office image and bilingual OCR check required in CI.
Test with the no-network, read-only Office runner and a private
job workspace. Never enable a host OCR fallback. See docs/RTF_POLICY.md.

For optional strict PDF use compose.pdf.strict.yaml with pdf-once.sh in addition to the Office supervisor. Initialize separate private volumes before opening the API. See docs/OFFICE_STAGES.md.

Apply migration 0011 before enabling Office traffic. Verify cleanup on synthetic data and follow docs/FRANCE_PORTABLE_PAIR.md before any rollout.

The `profiles` CI job uses `infra/profile-ci/compose.yaml` on native Linux
x86_64. It builds the application and parser images, generates fixtures, checks
all three profile routes with real containers, and runs the operator queue
scenarios in Chromium against the same isolated stand. See `docs/PROCESSING_PROFILES.ru.md` for the acceptance scope.

## Database application roles

The runtime and migration-role scripts require an explicit dedicated database.
Provision passwords privately, snapshot existing ACLs/owners and effective
application configuration, test on isolated PostgreSQL, then replace only
application connections. Do not remove bootstrap administration or modify other
databases/roles. Apply explicit runtime grants after migrations; new tables are
not implicitly granted. Never place migration credentials in runtime images.

Native Office source/config COPY steps must set the unprivileged 100:101 owner;
source snapshots may contain mode-0600 files. Verify imports as the runtime user
before native acceptance. API/PDF COPY ownership follows the same invariant.

For synthetic concurrency measurements through the loopback profile stand, use
`profile-ci/load.ts`. The workload definitions, success conditions and cgroup
sampling boundaries are in `docs/PARALLEL_BENCHMARK.md`.

The optional two-slot Office overlay and read-only aggregate queries are
documented in `docs/PARALLEL_PROCESSING.md`. A deployment must preserve the
same runner-root and shared spool volume identities across every participant.

Use the marked, disposable fault-project generator and controller described in
`docs/PARALLEL_BENCHMARK.md` for destructive worker and PostgreSQL scenarios.

The optional host monitor `parallel_alert.py` polls the same aggregate SQL
predicate as the metrics query. Keep operator events fixed and free of DB
diagnostics. Offline transition checks live in `test_parallel_alert.py`.

With parallel admission, the existing host one-use launchers invoke
`strict-standby.py`. Each strict family has one listening and one waiting fresh
generation, each with one pre-created stopped replacement. Keep the Docker CLI on the trusted host. Drain before changing
images or config. Handoff, crash adoption and memory accounting are specified
in `docs/PARALLEL_PROCESSING.md`.

The optional compose.parallel.basic.yaml adds a distinct basic Office root and
socket. Its actual CPU cap must match the first basic runner's site configuration.
The deployment and rollback contract is in docs/PARALLEL_PROCESSING.md.
