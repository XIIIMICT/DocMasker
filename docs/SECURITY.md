# Security

This is the canonical home for DocMasker's deployment boundary, PII handling,
cache/artifact security and input-threat assumptions. Hot-path rules live in
`back/AGENTS.md`, `back/src/jobs/AGENTS.md`, `back/src/masking/AGENTS.md`,
`front/AGENTS.md` and `infra/AGENTS.md`; the HTTP contract lives in
`docs/API.md`. Deferred hardening is tracked in `TODO.md`. Operational
procedures (backup, probes, runbooks) live in `docs/OPERATIONS.md`.

## 1. Deployment boundary: mandatory OIDC, private single-tenant service

- **Keycloak login is required.** Next.js runs Authorization Code + PKCE S256,
  validates the ID token and UserInfo, then keeps a signed `dm_session` cookie.
  There is no anonymous or local-password mode. The configuration and local
  stand are documented in `docs/KEYCLOAK.md`.
- **The Next server proxy is the backend trust boundary.** It verifies the
  session, rejects missing or mismatched browser origins on writes before
  reading the body and signs the `X-DocMasker-*` identity headers with HMAC-SHA256.
  FastAPI verifies their signature and age on every `/api/*` data request and
  checks the canonical Origin on writes. Direct backend requests without a
  valid signed identity receive 401. The browser calls only the front origin.
- **Durable jobs are scoped by stable OIDC `sub`.** Status, result and cancel
  queries filter by owner; another user's UUID and an ownerless pre-migration
  job return the same 404 as a missing job. New cache and dedupe keys include
  the owner scope. Existing ownerless rows are not assigned to a user.
  The browser keeps only the active opaque job id in
  `sessionStorage["docmasker.activeJob"]`, never input data or keys
  (`front/AGENTS.md` §Job Cancel/resume).
- **The product is still a private, single-tenant deployment.** OIDC accounts
  are separated at the job boundary, but there are no organizations, tenant
  administration, quotas or admin privileges. Do not expose the service
  publicly until the open isolation and deployment gates in
  `docs/PRODUCTION_READINESS.md` are closed.
- **Network layout:** the browser calls only its own origin; Next.js proxies
  `/api/*` server-side to `BACKEND_INTERNAL_URL` (`docs/API.md`, `front/AGENTS.md`).
  In prod the backend publishes only on loopback
  (`compose.yaml`: `127.0.0.1:${BACKEND_PORT}:${BACKEND_PORT}`) so it cannot be
  reached from the network. PostgreSQL and Valkey stay on private Compose
  networks; PostgreSQL exposes a loopback-only host port solely for host-side
  `just seed`/migrations (`infra/compose.db.yaml`), and CI publishes no data
  service ports (`infra/compose.ci.yaml`).
- Backend CORS allows only `AUTH_APP_ORIGIN`; there is no browser CORS hop
  (`docs/API.md`, `back/src/main.py`).
- The API and worker processes receive `AUTH_SECRET` through explicit Compose
  environment mappings for the shared Settings model. Only the API validates
  signed identity headers; workers consume owner context from job rows. The
  secret must never enter isolated handler containers.
- The `users` table stores OIDC subject, lowercase email, preferred username,
  name, verification status, role and the user-selected theme preference. These
  claims are not written to logs or metrics. Job rows store only the owner
  subject plus operational metadata.
  Office review/batch rows store owner, safe state, hashes, versions and
  artifact references; analyzed content remains in private, hash-verified files.
- **Out of scope by decision:** editing Keycloak identity claims, custom masking profile authoring and regex execution,
  clustering/Kubernetes, and an ML-based detector. OCR and conversion are in
  the implementation task and must not be described as permanently out of
  scope.

## 2. PII handling

Original sensitive values are present in uploaded inputs, owner-only review
data and private job artifacts. A confirmed masked result carries placeholders
or flattened masks; its separate recovery keys can restore the original or
visible PDF pixels. Sharing a document and its keys together permits recovery.

| Surface | Rule | Where / evidence |
|---|---|---|
| API responses | `stats` is aggregate-only; authenticated review responses intentionally contain source fragments, OCR and coordinates for that owner. No semantic PII headers; responses are no-store | `docs/API.md`; `back/src/masking/schemas.py`; `back/src/masking/ooxml/manifest.py` |
| Error bodies | `{code, detail, request_id}` + `X-Request-ID`. `detail` is a fixed Russian phrase; never a traceback, path, DB message, submitted value or keys text | `back/src/errors.py`; `docs/API.md` §Stable error contract; `test_errors.py::test_every_error_has_code_detail_request_id_and_header`, `::test_request_validation_error_does_not_echo_submitted_pii` |
| PostgreSQL rows | `users` stores the required OIDC profile; `jobs` stores its owner subject, opaque artifact ids and a safe `error_code`, never document text, keys, entity values, filenames or raw exception text | `back/src/auth/schema.py`, `back/src/jobs/schema.py`; `test_jobs_store.py::test_no_pii_columns_in_schema` |
| Logs | The app logs exception **types**, not exception messages; startup logs a label count and a short config digest. Opaque ids/codes may appear in diagnostics, never input text | `back/src/errors.py`; `back/src/main.py`; `back/src/jobs/worker.py` |
| `/metrics` | `dm_*` Prometheus exposition with bounded label vocabularies — no ids, keys, inputs, filenames or key names; the legacy JSON counters were removed | `back/src/main.py`; `docs/API.md` §`GET /metrics`; `test_metrics.py::test_backend_metrics_endpoint_is_prometheus_only`, `test_monitoring_contract.py` |
| Valkey key names | HMAC-SHA256 over a canonical fingerprint; no raw source hashes or PII in the key string | `back/src/jobs/cache/keys.py::build_cache_key`; `test_cache.py::test_key_does_not_leak_source_hash` |
| Test data | Synthetic fixtures only; no real PII is committed | `test_ooxml.py` ("No real PII is used"), `back/config/masking/exceptions.example.yaml` ("Synthetic examples only") |

Every `/api/*` response carries `Cache-Control: no-store` and `Pragma:
no-cache` (PII JSON, ZIPs, errors); the Next proxies forward both headers
(`docs/API.md`, `back/AGENTS.md` §11). Structured JSON logs with
request/job/worker correlation plus log rotation/retention are still deferred
(`TODO.md` §"Old stage 6 (deferred)") — current plain-text logs must be treated
as sensitive operational data.

## 3. Cache and artifact security

- **Cache module map.** `back/src/jobs/cache/` is a package with a stable
  import facade: `keys.py` owns the fingerprint/key construction and entry
  schema, `artifacts.py` owns the private spool and GC selection, `result.py`
  owns the Valkey wrapper. All existing `src.jobs.cache` imports keep working;
  the split changes no key, retention or metric semantics.
- **Versioned HMAC keys.** Valkey keys have the shape
  `docmasker:result:v{CACHE_NAMESPACE_VERSION}:{operation}:{HMAC-SHA256}`, where
  the HMAC payload is a canonical JSON fingerprint of the operation, exact
  input/keys hashes, normalized output name, masking ruleset version, config
  digest, result-manifest version, keys-format version, DOCX-transformer version
  and engine/entry/key-schema versions (`back/src/jobs/cache/keys.py`, ADR-0003 §Phase 3
  implementation note). The canonical config snapshot digest is always in the
  payload: a manual `MASKING_CONFIG_DIGEST` can only add invalidation, never
  disable it. `CACHE_KEY_SECRET` must be stable across restarts
  (≥16 chars); rotating it deliberately invalidates the whole cache. Bump the
  version settings whenever output semantics change, or stale results will be
  served (`back/src/jobs/AGENTS.md`).
- **References, not payloads.** Valkey stores a compact artifact-reference
  entry (artifact id, content hash, size, content type, manifest version). Large
  ZIP/DOCX results stay in the private `cache/` spool on the `jobs-data` volume;
  hits are hash-verified and a missing/corrupt artifact becomes a miss plus
  eviction, never a failed request (`back/src/jobs/cache/artifacts.py`,
  `test_cache.py::test_artifact_store_verifies_integrity`,
  `::test_corrupt_artifact_is_a_miss`, `::test_real_valkey_corrupt_entry_evicts`).
  A bounded, age-based worker GC collects only artifacts older than the
  retention floor plus grace; reuse refreshes mtime and publication verifies
  the file after `SET`, so no live reference is deliberately deleted. GC
  reports only aggregate counts/bytes (`docs/OPERATIONS.md`).
- **Private spool.** Job inputs/keys/results are id-keyed files
  (`<jobs_dir>/<job_id>.input|.keys|.result`) in the private `dm-jobs-data`
  volume, shared only by `back` and `worker`; paths are uuid4-validated (no
  traversal) and writes are atomic temp-file + `os.replace`
  (`back/src/jobs/storage.py`, `compose.yaml`, `infra/AGENTS.md`). Nothing is
  served from a public static directory; results are streamed with `FileResponse`.
  DOCX transform outputs are attempt-owned `.dm-transform-*` temp files: the
  path transform publishes atomically and the job owner removes any temp output
  on collision, cancellation, parse/serialization error or worker failure,
  without deleting another job's artifact or a published cache entry
  (`back/src/masking/ooxml/package.py`, `back/src/jobs/operations.py`,
  `back/tests/test_transform_cleanup.py`).
- **Cache writes are post-fenced.** An entry is written only after the guarded
  `succeeded` transition; cancelled/failed jobs and validation errors never
  populate the cache, and a Valkey outage degrades to misses, never a 500
  (`back/src/jobs/AGENTS.md`,
  `test_jobs_worker.py::test_cancelled_job_never_populates_cache`,
  `test_cache.py::test_valkey_outage_degrades_to_misses`). Duplicate active
  submissions dedupe in PostgreSQL, not via an unfenced Valkey lock
  (`test_jobs_worker.py::test_identical_concurrent_submissions_attach_to_one_job`).

Personal result-cache use is disabled pending end-to-end isolation
verification; owner-scoped active-job deduplication remains in effect. The
cache implementation and its retention rules above describe the substrate,
not an authorization to enable personal-result reuse.

## Processing isolation and protected downloads

Office and PDF handlers run without network, database access, application
credentials, Docker socket or the job volume. Their private Unix sockets use
peer checks; handlers run as an unprivileged user with a read-only root,
resource limits, Landlock ABI at least 6 and seccomp. Readiness probes bind
the caller to the actual handler runtime; a failed check never falls back to
a weaker profile. Enhanced work has its own lane, while strict handlers accept
one operation, require user confirmation and are started by a trusted host-side
command or supervisor.

PostgreSQL application containers receive a restricted runtime role. The
separate migrator owns the DocMasker tables; local bootstrap uses an owner only
to provision these two roles. Bootstrap refuses unexpected role privileges or
an inherited runtime CREATE privilege instead of changing shared Keycloak
permissions. See `docs/OPERATIONS.md`.

Protected YAML is encrypted locally with Argon2id-derived AES-256-GCM; its
password never goes to the server. Basic protection is optional, enhanced
requires at least eight characters for keys, and strict requires at least
twelve for keys and the whole pair ZIP. A documents-only or originals-only ZIP
does not receive automatic encryption. Office recovery keys bind exact result
bytes; PDF pixel keys bind the rendered masked pages and restore visible
pixels only. Failed PDF and Office recovery inputs are retained in the private
spool for retry, bounded by the job TTL and owner deletion.

## 4. Input threat assumptions and limits

All uploaded content is hostile; the frontend is explicitly **not** a trust
boundary (`docs/API.md`, `docs/DOCX_SUPPORT.md` §"Rejection"). The backend
enforces every limit.

- **DOCX uploads are OPC/ZIP packages, never trusted by extension.**
  `back/src/masking/docx_validation.py` checks required parts, entry count
   (10,000), total uncompressed bytes (10x `UPLOAD_MAX_MB`), compression ratio
   (>1,000 on a large entry = zip bomb), the ZIP encryption flag, and hostile
   entry names (absolute/drive/traversal/backslash/NUL/control/duplicate).
   Output ZIP entry names are flat and derived from a shared sanitised stem
   (`archives.py::safe_stem`), so a Windows-style upload filename cannot create
   a path in a Windows extractor. Tests: `test_docx_validation.py`,
   `test_archives.py`, `test_mask_file.py`, `test_jobs_api.py`.
  `test_oversized_uncompressed_content_is_rejected_with_413`) and
  `test_mask_file.py` (`test_mask_file_rejects_garbage_bytes_with_415`).
- **XML is parsed defensively.** `back/src/masking/ooxml/package.py` uses
  `defusedxml.lxml` with DTD/entities/network disabled and resolves parts by
  namespace URI, not literal prefixes. Embedded OLE/`*.bin` objects, unsafe or
  malformed XML and oversized parts fail closed with 422
  (`OoxmlPackageError`) rather than returning a partially masked document —
  no warning-only "best effort" path exists (`docs/DOCX_SUPPORT.md`,
  `test_ooxml.py::test_malformed_xml_is_rejected`,
  `::test_embedded_binary_object_is_rejected`).
- **Streaming bounds.** `back/src/uploads.py::stage_upload` counts real bytes
  in 64 KiB chunks (Content-Length is never trusted), validates from the staged
  path and cleans up on error/abort; text/keys limits (`MAX_TEXT_CHARS`,
  `MAX_KEYS_CHARS`) return 413 (`test_uploads.py`, `docs/API.md` §Streaming).
- **Embedded raster pixels in DOCX are not inspected**: they are copied and
  reported as `raster_image_ocr: not_performed`. PDF scans have a separate
  local OCR/raster workflow, which requires manual review and does not promise
  complete detection (`docs/DOCX_SUPPORT.md`, `docs/PDF_OCR_MVP.md`).
- Request work is bounded by proxy timeouts (15 s JSON/job, 120 s upload, 300 s
  result, 20 min client job wait) and large work becomes a durable job; see
  `docs/API.md` §Proxy timeout policy. Auth routes have per-process rate
  limits; general API rate limiting at the reverse proxy remains an operator
  deployment gate.

## 5. Secrets and configuration management

- The single source of environment settings is the **root `.env`**, created
  from `.env.example` (`cp .env.example .env`) and gitignored; Compose loads it
  via `env_file` and fails loudly on missing required values (`:?`). Only
  obvious placeholders are committed (`.env.example`, `justfile`,
  `infra/AGENTS.md`).
- `back/config/masking/exceptions.yaml` holds real project exceptions, is
  gitignored, excluded from the image (`back/.dockerignore`) and mounted
  read-only into `back`/`worker` by `compose.yaml`. CI uses the synthetic
  `exceptions.example.yaml`. No real names/PII belong in either file. Validate
  without starting the app:
  `uv run --directory back python -m src.masking.validate_config`
  (`back/src/masking/AGENTS.md`).
- Configuration is one immutable startup snapshot with a non-reversible
  digest; invalid/duplicate/conflicting entries fail startup. There is no hot
  reload — restart to apply changes (`back/src/masking/AGENTS.md`).
- `CACHE_KEY_SECRET`, PostgreSQL credentials and the Valkey password are
  secrets: rotate them deliberately (rotation invalidates cached results) and
  never commit them. CI uses its own isolated credentials in
  `.github/workflows/ci.yaml`.
- Never commit debug artifacts or probe scripts with captured data
  (`AGENTS.md`, `docs/WORKFLOW.md`).

## 6. Known build-time TLS bypasses (accepted, not silently assumed safe)

Both bypasses are kept **by maintainer decision**, mirroring ReportCollector
(`TODO.md` §"Blocked / external", `infra/AGENTS.md`):

- `back/Dockerfile` installs dependencies with
  `uv sync --allow-insecure-host pypi.org --allow-insecure-host files.pythonhosted.org`.
- `front/Dockerfile` sets `NODE_TLS_REJECT_UNAUTHORIZED=0` in its base/build
  stage. It is a build/dev setting: the production stage runs as the image's
  `node` user and does not inherit that variable.

These are workarounds for a corporate proxy, **not** a production TLS trust
decision. Replacing them with a trusted CA (`NODE_EXTRA_CA_CERTS` or the system
trust store, `UV_SYSTEM_CERTS=1` / `NODE_OPTIONS=--use-system-ca` already exported
by the `justfile` for host runs) is tracked in `TODO.md`, "Old stage 6 (deferred)".

## 7. Explicitly deferred security work

From `TODO.md`, "Old stage 6 (deferred)" and `docs/OPERATIONS.md` (do not claim these are done):

- reverse-proxy/TLS example, upload limits, timeouts and general API rate
  limits at the proxy; auth-route rate limiting does not replace these controls;
- container hardening (`read_only`, `tmpfs`, `cap_drop`, `no-new-privileges`,
  `pids_limit`, resource limits), removal of the loopback backend port when a
  proxy exists;
- structured PII-safe logs with request/job/worker correlation, log rotation
  and retention (the metrics themselves are implemented — `docs/OPERATIONS.md` §4);
- wiring `/ready` into Compose/CI healthchecks and a front readiness route;
- branch protection / required check `CI required` — a **GitHub-side setting**,
  never claim it is enabled from the repository (`docs/WORKFLOW.md`).
