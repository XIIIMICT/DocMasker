# infra/ — deployment agent guide

Compose, ports, volumes and CI invariants — a level-2 guide. Root `AGENTS.md`
is the entry point; durable detail lives in `docs/ARCHITECTURE.md`,
`docs/WORKFLOW.md`, `docs/OPERATIONS.md`, `docs/SECURITY.md`, `docs/TESTING.md`.

## Compose layout

- The frontend build image and CI pin Bun 1.5.0; keep this aligned with the
  `front/package.json` engine and lockfile when upgrading dependencies.
- The pinned `just` 1.55.1 parses `windows-shell` on both Linux and Windows;
  a `[windows]` attribute on `set shell` fails to parse on this Linux version.
- `compose.yaml` (name `docmasker`) has profiles `prod` and `dev` for the
  **application only**: `back`, `worker`, `front` / `back-dev`, `worker-dev`,
  `front-dev` plus `office-runner` and `pdf-basic` (dev built with `develop.watch` syncing
  API and front source; restart `just dev` to rebuild the worker).
- Office and PDF runners have no network, application secrets or jobs volume,
  and communicate through dedicated socket volumes. Preserve their non-root
  UID, read-only root, limits, peer checks and mandatory Landlock ABI 6 /
  seccomp boundary. Probes verify actual handler versions. `just dev` and
  `just prod` start the separate elevated lane; `just enhanced-stand` can also
  start it independently. `just strict-office` / `just strict-pdf`
  use the host-controlled one-shot starter. The `strict-office-service` and
  `strict-pdf-service` recipes run a trusted host supervisor that serializes
  starts and stops on a failed handler. Never silently fall back to basic.
- PostgreSQL and Valkey are **not** part of those profiles and are not pulled
  in by `depends_on`. They live in `infra/compose.db.yaml` (included from
  `compose.yaml`) and are started explicitly with `just db-stand` — the same
  pattern as ReportCollector. Backend `DATABASE_URL`/`VALKEY_URL` point to the
  compose service names on the private networks; seed/migrate from the host
  reach PostgreSQL via loopback `${POSTGRES_PORT:-15433}`.
- `just dev` / `just prod` therefore require a running stand:
  `just db-stand` then `just seed` (starts local Keycloak, seeds the
  `SUPPORT_MAIL` test login and applies Alembic to head, currently
  `0008_pdf_drafts`, and verifies the owner/workflow/profile schema contract) before starting the
  app. `just migrate` applies migrations without seeding (legacy host path);
  `just revision "msg"` creates an Alembic revision. Deployment migrations use
  `just migrate-docker`, which rebuilds `docmasker-back:latest` from the current
  tree — see `docs/OPERATIONS.md` §2.2. The gated `just seed-docker` /
  `just seed-docker-current` / `just seed-docker-reset` reuse the **same** image
  and the root model's `migration` profile (included from
  `infra/compose.migrate.yaml`, no second image, no new secret);
  `ALLOW_SEED=1` gates any seed and the reset needs two more shell opt-ins —
  `docs/OPERATIONS.md` §2.3.
- `infra/compose.monitoring.yaml` is included with **no profiles**: alloy is
  always started (`just monitoring`, external Loki), the rest is selected by
  `just monitoring-stand`. Every published monitoring/admin port is bound to
  `127.0.0.1` by default; `infra/check-monitoring-binds.py` (CI `config` job)
  rejects host-wide bindings in all Compose files except the deliberately
  public `front` service. Expose a dashboard only through a separately
  configured authenticated reverse proxy. See `docs/ARCHITECTURE.md`
  (Observability) and `docs/OPERATIONS.md` §8. `just drift-check` runs the workspace-level
  `../infra/check-drift.py` to verify byte-identical shared Loki configs and
  Alertmanager entrypoints across all three projects and the DWH stack.
- `infra/compose.ci.yaml` is the isolated CI stack: back **18001**, front
  **15001** (loopback-only), with a synthetic `SUPPORT_MAIL` fixture so e2e
  sees the real header support link; CI Keycloak is loopback-only on **18081**
  (the development stand uses **18080**) with
  a synthetic realm/client; postgres/valkey are **private** (no published
  ports), never load the developer's `.env`, and the `jobs-data` volume is
  mounted into `back` and `worker`. CI boots `back worker front` with
  `--wait --wait-timeout 180` after the infra healthchecks pass.
- Nightly migration and seed jobs attach their disposable PostgreSQL service
  to the Compose network under a private alias. A port published only on the
  runner's loopback cannot be reached through `host.docker.internal`.
- `infra/compose.auth.yaml` adds the unprofiled local Keycloak service. Normal
  `just dev`/`just prod` recipes name only app services and do not start it;
  `just auth-stand` starts it explicitly. Its client secret comes from root
  `.env` and is substituted into the realm import only inside the container.
  Keep the redirect URI, `AUTH_APP_ORIGIN`, public issuer and callback host in
  sync. Do not copy production issuers or credentials into the example realm.
  See `docs/KEYCLOAK.md`.
- Private socket volumes hold only the corresponding isolated runner sockets;
  `postgres-data` (`dm-postgres-data`, PGDATA
  `/var/lib/postgresql/19/docker` on PostgreSQL 19) holds the authoritative job
  state and **must be backed up**; a 19 image must never be pointed at an 18
  data directory — recreate the volume with a dump/restore or `pg_upgrade`
  (`docs/RUNBOOKS.md`); `jobs-data`
  (`dm-jobs-data`) holds id-keyed input/result artifacts (`JOBS_DIR=/app/jobs`),
  shared by `back` and `worker`. The included one-off `migrator` service mounts
  neither the jobs volume nor the private exceptions. Neither volume is published.
  PostgreSQL does
  **not** make local files distributed — multi-host workers need a shared or
  object-storage adapter (out of scope). `back/Dockerfile` creates `/app/jobs`
  owned by `appuser`.
- `pgbackup` (`dm-pgbackup`) in `infra/compose.db.yaml` + `infra/backup/` is a
  logical-backup sidecar: daily `pg_dump -Fc` into the private volume
  `dm-postgres-backups`, weekly restore drill into a scratch DB with a
  fingerprint assertion, optional off-host copy. It is **not** in `just
  db-stand`'s explicit service list: `just backup-stand` starts it, `just
  backup-now` / `just backup-drill` are one-shot, `just backup-logs` shows why a
  run failed. Prometheus scrapes `pgbackup:9113` as `docmasker-pg-backup` (no
  host publication); `BACKUP_METRICS_HOST`/`BACKUP_METRICS_PORT` override the
  target. No new credentials: `POSTGRES_*` are reused. Contract and OPEN items
  (`BACKUP_OFFHOST_TARGET` empty by default, target host, alert mail) —
  `docs/RUNBOOKS.md`.

## Ports & env

- Ports come from the root `.env`, single source: `FRONT_PORT=5001`,
  `BACKEND_PORT=8001` — mandatory (`:?`), spread into Dockerfile ARGs, port
  publishing and healthchecks. 5000/8000 are occupied by ReportCollector —
  do not reuse.
- Prod `back` publishes `127.0.0.1:${BACKEND_PORT}:${BACKEND_PORT}`
  (loopback-only; the browser must go through the front proxy).
  `BACKEND_INTERNAL_URL` is derived from the compose service name +
  `BACKEND_PORT`; the browser calls only its own origin (no CORS).
- PostgreSQL host/port are split exactly like ReportCollector: `.env` keeps
  `POSTGRES_HOST=localhost` + `POSTGRES_PORT=15433` for **host-side** scripts
  (`just seed`, migrations, local backend), while compose overrides
  the host with `POSTGRES_HOST_DOCKER` (default `postgres`, the compose service
  name). App containers receive only the restricted runtime role; the owner is
  used for local provisioning and migrations use the separate migrator role
  and optional `MIGRATOR_DATABASE_URL`. Never rewrite docker host values in
  `.env` just to seed. `POSTGRES_USER/PASSWORD/DB`,
  `DB_POOL_SIZE`,
  `DB_MAX_OVERFLOW`, `DB_CONNECT_TIMEOUT_SECONDS`, `VALKEY_URL`,
  `VALKEY_PASSWORD` (Valkey runs with `--requirepass`; prod `back`/`worker`
  get the password via `VALKEY_URL`), `CACHE_ENABLED`, `CACHE_KEY_SECRET`
  (stable HMAC secret ≥16 chars; startup fails without it when caching is
  on), `CACHE_TTL_SECONDS`, `CACHE_GC_INTERVAL_SECONDS` (worker cache-artifact
  collection, default 900 s), `CACHE_NAMESPACE_VERSION`, `CACHE_MAX_ENTRIES`,
  `CACHE_MAX_MEMORY_MB`, `MASKING_RULESET_VERSION`,
  `RESULT_MANIFEST_VERSION`, `MASKING_CONFIG_DIGEST`, `KEYS_FORMAT_VERSION`,
  `DOCX_TRANSFORMER_VERSION`.
  Production startup fails clearly when credentials are missing (`:?` in
  compose). Valkey stays private to the internal network.
- The API and both worker variants receive `AUTH_APP_ORIGIN` and `AUTH_SECRET`
  explicitly because they share the validated Settings model. Only the API
  verifies signed identity headers; workers use the owner context already
  persisted on each job. Do not pass this HMAC secret to isolated Office/PDF
  handlers.
- The dev worker binds metrics to `worker-dev` on its own Docker network.
  Keep the production Prometheus target independent of this service name.
- Keep browser session files, traces, and test reports outside the frontend
  build context. Playwright writes a signed session to `front/.auth/`.
- Masking config: `MASKING_CONFIG_DIR=/app/config/masking` (default in the
  image), `MASKING_CONFIG_DIGEST=auto` (computed from the loaded snapshot).
  `back/config/masking/` is copied into the image **except** the private
  `exceptions.yaml` (`back/.dockerignore`); compose mounts
  `./back/config/masking/exceptions.yaml` read-only into `back`/`worker` in
  prod and dev. CI uses the synthetic `exceptions.example.yaml` fallback.
  No hot reload: restart to pick up config changes.
- Job thresholds/limits in `.env.example`: `SYNC_MAX_TEXT_CHARS`,
  `SYNC_MAX_DOCX_BYTES`, `SYNC_MAX_DOCX_PARAGRAPHS`, `JOBS_MAX_ACTIVE` (32),
  `JOBS_CONCURRENCY` (4), `JOBS_RETRY_AFTER_SECONDS` (45, typed 429 hint),
  `JOBS_MAX_ATTEMPTS`, `JOBS_LEASE_SECONDS`,
  `JOBS_POLL_SECONDS`, `JOBS_TTL_SECONDS`, `JOBS_MIN_FREE_BYTES` (artifact
  free-space floor, default 1 GiB — keep the Prometheus alert and the
  artifact-disk dashboard threshold in sync when overriding it), `UPLOAD_MAX_MB`,
  `MAX_TEXT_CHARS`, `MAX_KEYS_CHARS`.

## Health & lifecycle

- Backend `GET /health` is a simple liveness probe (`{"status":"ok"}`, no
  model to load); front `/api/health` is a Next route. The backend also has
  `GET /ready` (PostgreSQL check, 503 when down) and `GET /metrics` (the `dm_*`
  Prometheus scrape without PII; the legacy JSON answer was removed) on the backend — but **wiring them into compose/CI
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

## Containers & TLS (current state, stage 6 deferred)

- Back image is Alpine, runs as `appuser` (non-root). Front prod image runs as
  the image's `node` user with `--chown=node:node` copies.
- TLS verification is **bypassed at build time on purpose** (maintainer
  decision, mirrors ReportCollector): `back/Dockerfile` uses
  `uv sync --allow-insecure-host pypi.org --allow-insecure-host
  files.pythonhosted.org`; `front/Dockerfile` base stage sets
  `NODE_TLS_REJECT_UNAUTHORIZED=0` (build/dev only — the Node prod runtime
  does not inherit it). Replacing with a trusted corporate CA
  (`NODE_EXTRA_CA_CERTS` / system trust store) belongs to stage 6.
- Container hardening (`read_only`, `tmpfs`, `cap_drop`, `no-new-privileges`,
  `pids_limit`, resource limits) and reverse-proxy/TLS/auth guidance are
  **deferred** — see `TODO.md`. Observability is no longer deferred: see the
  monitoring bullet above and `docs/OPERATIONS.md` §8.

## CI

- `.github/workflows/ci.yaml` triggers on push/PR to `main`/`dev`. Jobs:
  `config` (actionlint + compose config), `back` (ruff/ty/pytest ≥80%
  branch coverage), `front` (typecheck/lint/format/unit + 65% line-coverage
  gate via `front/scripts/check-coverage.mjs`), `secrets` (gitleaks over the
  full history), `production` (needs config+back+front, builds prod images,
  boots back+worker+front, asserts the smoke test list, runs Playwright
  `smoke`), `required` (aggregate gate).
- `dependency-review.yaml` (PR dependency review) and `docker-release.yaml`
  (tag-triggered publication of the exact images CI tested) mirror the other
  two repositories. Backend CI sets `DATABASE_URL` for Alembic in addition to
  `TEST_DATABASE_URL` for pytest — migrations read the former.
- `.github/workflows/nightly.yaml` adds a `seed_smoke` job: pinned `just`,
  `just seed-docker` twice with explicit `ALLOW_SEED=1` / `ALLOW_LOCAL_DB=1`
  and `just seed-docker-current` to assert
  `0008_pdf_drafts` + the owner/workflow/profile schema contract, and `DROP SCHEMA ...
  CASCADE` cleanup on a throwaway schema. It is not part of `CI required`.
- Branch protection / required check `CI required` is configured in **GitHub
  repository settings** — the repo cannot enable it; keep the checklist in
  `TODO.md`, never claim it is active.
- `docker compose --profile prod --profile dev config --quiet` and
  `docker compose -f infra/compose.ci.yaml config --quiet` must stay green;
  actionlint via `rhysd/actionlint:1.7.12` must pass after workflow edits.
