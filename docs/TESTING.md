# Testing

This is the canonical home for the component-to-test map, the required
failure-scenario matrix and the verification commands. Toolchain conventions,
CI job descriptions and the quality table live in `docs/WORKFLOW.md`; backend
hot-path test notes in `back/AGENTS.md`, `back/src/jobs/AGENTS.md` and
`back/src/masking/AGENTS.md`; frontend notes in `front/AGENTS.md`. The scenario
source is Implementation Brief §14 (the implementation brief (removed after Phase 8; remaining items in `TODO.md`)).

Status labels below mean: **Covered** = a named test exists in the repository;
**Recorded** = a historical run is documented, not re-run here; **TODO** =
genuinely deferred and must not be claimed as passed. A named test proves the
code path at test time; it is not a substitute for a live stress drill.

## 1. Component-to-test map

The unreleased Office stages add `test_original_recovery.py`,
`test_office_confirmation_repository.py`, `test_office_authority.py`,
`test_office_{batch,docx,rtf,xlsx,settings,engine,boundaries,transport,supervisor}.py`.
Authority tests use actual PostgreSQL and HTTP sessions with synthetic adapters;
transport tests use an actual Unix socket peer, supervisor tests instrument a
synthetic process family. Neither substitutes for native Linux enforcement.
`office-confirmation`, `office-batch` and `office-formats` Playwright smoke specs
require `E2E_OFFICE_STAGES=true` and explicit synthetic fixture paths. Keep actual
download/Excel/native-conversion evidence separate from unit results. Contract:
[Office stages](OFFICE_STAGES.md).

### Backend (`back/tests/`, pytest, deterministic/offline unless noted)

| Component | Tests |
|---|---|
| Detectors, span policy, labels | `test_rule_based.py`, `test_labels_api.py` |
| Placeholders and keys YAML | `test_mapping.py`, `test_keys_v2.py`, `test_unmask.py` |
| One masking config / exceptions | `test_config.py`, `test_keys_v2.py` |
| Long-text windowing & boundaries | `test_windowed.py` |
| Text endpoints | `test_mask.py`, `test_unmask.py` |
| DOCX package validation | `test_docx_validation.py` |
| OOXML/OPC transform + manifest parity | `test_ooxml.py`, `test_docx.py` |
| File endpoints / flat ZIP / manifest | `test_mask_file.py` |
| Streaming upload staging, paragraph count | `test_uploads.py` |
| Bounded CPU/IO pools | `test_executor.py` |
| Job repository / schema / TTL / GC | `test_jobs_store.py` (needs `TEST_DATABASE_URL`) |
| Worker lifecycle & failure injection | `test_jobs_worker.py` (needs `TEST_DATABASE_URL`) |
| Job API (202/status/result/cancel) | `test_jobs_api.py`, `test_jobs_routing.py` |
| Valkey cache | `test_cache.py` (fake client offline; real Valkey via `TEST_VALKEY_URL`) |
| Stable error contract / no PII leakage | `test_errors.py` |
| Readiness and coarse metrics | `test_readiness.py` |
| Cross-field settings validation | `test_settings_validation.py` |

`test_jobs_*.py`, `test_cache.py` and parts of `test_jobs_api.py` skip without
a real PostgreSQL/Valkey stand (`just db-stand` + `just seed`, then
`TEST_DATABASE_URL` / `TEST_VALKEY_URL`); see `docs/WORKFLOW.md` and
`back/src/jobs/AGENTS.md`.

### Frontend unit (`bun test` + happy-dom, `__tests__/` next to the code)

Shared Office routing: `features/masking/__tests__/office-entry.test.tsx` covers
picker/drop dispatch, unsupported/unreadable-file preservation, source-bound
decision reset, separate mode drafts and converted-Office admission.
`e2e/office-entry.smoke.spec.ts` covers real DOCX/XLSX picker/drop uploads,
keyboard entry switching, PDF/Office draft isolation, both themes at 1440/390 px,
and independent XLSX amount opt-in/reset. Existing profile/money cycle scenarios
remain responsible for actual downloads, own recovery and foreign-key rejection.

Shared recovery: `recovery-upload.test.ts` exercises bounded ZIP metadata/stream
inspection, ambiguity/path/encryption/size/CRC refusals and key discriminators.
`recovery-workflow.test.tsx` covers atomic drafts, explicit staging, mode isolation,
busy drops and late reads. `e2e/recovery-upload.smoke.spec.ts` uses actual product
masking downloads, all four pair/ZIP picker/drop routes for DOCX/XLSX, foreign-key
422, nested YAML/textarea drops, invalid replacement, busy refusal, TXT/manual
YAML, help and both themes at 1440/390 px. Independent downloaded-artifact checks
must compare values, Excel types/number formats and recoverable core metadata;
UI readiness alone is not restoration proof. Combined PDF/secret acceptance must
name the exact supplied frozen snapshot/backend, not substitute component-only tests.

Onboarding browser coverage: `e2e/welcome.smoke.spec.ts` verifies automatic
opening after entry, CTA/close/Escape dismissal, focus return, reopening after
switching Word/Excel, and phone layout in both themes. Screenshots wait for
HeroUI's entrance animation to finish. Review tests dismiss onboarding before
working with document controls; `temporary-access.smoke.spec.ts` covers real
temporary login, guide dismissal, and logout together.

`shared/__tests__/config.test.ts`, `shared/__tests__/mask-stats.test.ts`,
`shared/api/__tests__/mask.test.ts`, `shared/api/__tests__/mask-archive.test.ts`,
`shared/api/__tests__/jobs.test.ts`, `shared/api/__tests__/timeouts.test.ts`,
`shared/ui/__tests__/docx-viewer.test.ts`, `shared/ui/__tests__/theme-switcher.test.ts`,
`shared/ui/__tests__/support-button.test.ts`,
`features/masking/__tests__/corrections.test.ts` (align → re-mask → keys
round-trip, label change, add/move/remove, overlap rejection),
`shared/hooks/__tests__/use-synced-scroll.test.ts`. Setup: `front/bunfig.toml`
→ `front/src/test-setup.ts` (`front/AGENTS.md`).

### Browser smoke (Playwright, project `smoke`, needs a running stack)

`front/e2e/health.spec.ts`, `front/e2e/smoke.spec.ts`,
`front/e2e/rerender-smoke.spec.ts`. CI explicitly asserts that all three files
are discovered via `playwright test --project=smoke --list` before running them
(`.github/workflows/ci.yaml`, `production` job). Config: `front/playwright.config.ts`
(`E2E_BASE_URL`, default `http://127.0.0.1:5001`, `workers: 1`, Chromium);
`front/local.playwright.config.ts` is the local-only Chrome-on-PATH helper.
Probe files (`*-probe*`, `probe/`) are excluded. Recorded run counts differ
between `docs/WORKFLOW.md` and `docs/PRODUCTION_READINESS.md` — treat those as
historical records and rely on the `--list` assertion for the current set.
`smoke.spec.ts` also covers client-side manual correction: entity chips, label
change with keys rewrite, the mirrored highlight in the original pane, the
hover tooltip with the original value, the three-action placeholder menu and
the word-based range editor, plus reset.

## 2. Required failure scenarios (Brief §14, condensed)

| Scenario | Status | Evidence / gap |
|---|---|---|
| Migration from an empty DB | **Covered** | CI `back` job runs `alembic upgrade head`; isolated prod stack migrates before smoke (`.github/workflows/ci.yaml`) |
| Previous-schema / live-data migration | **Recorded** | Baseline had 0 rows; approved quiesce/reset instead of a data migration (`docs/IMPLEMENTATION_BASELINE.md`, ADR-0003). No live-data migration drill |
| Two workers claim without duplicate live ownership; `SKIP LOCKED` | **Covered** | `test_jobs_store.py::test_concurrent_claims_never_share_a_lease`, `::test_claim_is_exclusive_and_bounded`, `::test_staging_is_not_claimable` |
| Heartbeat survives a blocking operation beyond the lease | **Covered** | `test_jobs_worker.py::test_heartbeat_keeps_a_long_operation_owned` (sleeps >2 lease intervals), `::test_lease_loss_stops_execution` |
| Stale fencing token cannot heartbeat / fail / cancel / succeed / publish | **Covered** | `test_jobs_worker.py::test_stale_token_cannot_publish_a_result`; `test_jobs_store.py::test_heartbeat_fails_without_ownership` |
| Lease expiry increments attempts and fails at the configured maximum | **Covered** | `test_jobs_store.py::test_stale_lease_is_reclaimed`, `::test_retryable_failure_requeues_then_fails`; `test_jobs_worker.py::test_failed_job_is_retried_then_final` |
| Queue full → stable 429, no staging artifacts | **Covered** | `test_jobs_store.py::test_queue_full_is_bounded`, `::test_queue_full_leaves_no_staging_row`, `test_jobs_api.py::test_queue_full_returns_429` |
| Cancellation: queued immediate, running at checkpoint, no result/cache | **Covered** | `test_jobs_api.py::test_cancel_job`; `test_jobs_store.py::test_cancel_only_affects_active_jobs`, `::test_running_cancel_is_a_request_acknowledged_by_the_worker`; `test_jobs_worker.py::test_cancel_before_processing_publishes_nothing`, `::test_cancelled_job_never_populates_cache`; e2e `smoke.spec.ts` Cancel scenario |
| TTL: result clock starts on completion; active jobs never expire; cleanup idempotent | **Covered** | `test_jobs_store.py::test_result_ttl_starts_on_completion`, `::test_active_jobs_are_never_swept`, `::test_ttl_sweep_removes_rows_and_artifacts`; `test_jobs_worker.py::test_sweep_removes_expired_jobs_and_artifacts` |
| SIGTERM: stop claims, drain in-flight jobs, heartbeats continue | **Partial** | Implemented in `back/src/jobs/worker.py`; live `docker compose restart worker` during Phase 8 stress did not duplicate/lose a result, but no controlled SIGTERM-with-in-flight drill is recorded (`TODO.md`, "Old stage 6 (deferred)") |
| Transient PostgreSQL outage must not kill the worker | **Covered** | `test_jobs_worker.py::test_worker_poll_survives_transient_db_error`, `::test_heartbeat_survives_transient_db_error`; live CI-stack database restart in Phase 8: `/ready` briefly 503 then ready, worker stayed up and the in-flight job succeeded |
| Crash after staging / DB commit / processing / ZIP creation / before commit | **Partial** | Staging-reconcile, repository-restart, stale-token and cancellation injection tests exist (`test_jobs_store.py::test_state_survives_repository_restart`, `test_jobs_worker.py`); full crash-window matrix on target hardware is TODO |
| Invalid user data non-retryable; transient failures bounded backoff | **Covered** | `test_jobs_store.py::test_non_retryable_failure_is_final`, `::test_retryable_failure_requeues_then_fails`; `back/src/jobs/worker.py::classify` |
| PostgreSQL outage/pool exhaustion returns a bounded error, health never hangs | **Partial** | `/ready` 503 and `/metrics` degradation covered by `test_readiness.py`; live PostgreSQL restart in Phase 8 showed bounded errors, `/health` 200 throughout and recovery after restart; pool exhaustion drill still TODO |
| Identical inputs → deterministic key + hit; keys bytes change the key | **Covered** | `test_cache.py::test_same_inputs_produce_the_same_key`, `::test_different_docx_bytes_produce_different_keys`, `::test_different_keys_yaml_changes_demask_key`, `::test_different_output_filename_changes_key` |
| Config digest / ruleset / manifest / namespace version invalidation | **Covered** | `test_cache.py::test_exception_digest_changes_key`, `::test_ruleset_version_bump_invalidates`, `::test_manifest_and_namespace_versions_invalidate` |
| Corrupt/missing artifact or Valkey loss → miss, not failure | **Covered** | `test_cache.py::test_corrupt_artifact_is_a_miss`, `::test_valkey_outage_degrades_to_misses`, `::test_real_valkey_corrupt_entry_evicts` |
| Cache hit verifies integrity; writes only after fenced success; no failed/cancelled cached | **Covered** | `test_cache.py::test_artifact_store_verifies_integrity`; `test_jobs_worker.py::test_cancelled_job_never_populates_cache`; `back/src/jobs/AGENTS.md` |
| Two concurrent identical jobs cannot corrupt a shared artifact | **Covered** | `test_jobs_worker.py::test_identical_concurrent_submissions_attach_to_one_job` (PostgreSQL dedupe, not a Valkey lock) |
| Cache TTL/memory/eviction bounded and observable; key names leak no PII | **Covered** | `test_cache.py::test_hit_miss_write_and_eviction`, `::test_key_does_not_leak_source_hash`; limits in `.env.example`; target-hardware memory pressure TODO |
| Entity spans survive window boundaries; offsets stay absolute | **Covered** | `test_windowed.py::test_all_entity_types_survive_window_boundaries`, `::test_long_address_crossing_boundary_is_not_cut`, `::test_windowed_offsets_are_absolute`, `::test_dedupe_boundary_spans_is_deterministic` |
| OOXML part coverage, namespace variants, >64 KiB markers, unsafe/embedded content | **Covered** | `test_ooxml.py::test_all_supported_parts_are_masked_and_restored`, `::test_default_namespace_is_processed_identically`, `::test_marker_after_64kib_is_still_found`, `::test_malformed_xml_is_rejected`, `::test_embedded_binary_object_is_rejected`; `test_docx_validation.py` |
| Sync vs job manifest parity; frontend reads manifest, not headers | **Covered** | `test_ooxml.py::test_sync_and_job_manifest_parity`, `::test_manifest_validation_rejects_bad_schema`, `test_mask_file.py`; e2e `smoke.spec.ts` manifest scenario |
| Stable error envelope, no PII/path/traceback in errors or rows or keys | **Covered** | `test_errors.py::test_every_error_has_code_detail_request_id_and_header`, `::test_request_validation_error_does_not_echo_submitted_pii`; `test_jobs_store.py::test_no_pii_columns_in_schema`; `test_cache.py::test_key_does_not_leak_source_hash` |
| Bounded route timeouts; streaming upload counts real bytes; results streamed | **Covered** | `timeouts.test.ts`, `mask.test.ts::proxy timeouts`; `test_uploads.py::test_stage_upload_counts_real_bytes_not_content_length`, `::test_stage_upload_rejects_oversized_stream_and_cleans_up`; `docs/API.md` §Proxy timeout policy |
| `Cache-Control: no-store` on result; verify remaining document/key responses | **Partial** | `test_jobs_api.py::test_result_serves_zip_with_no_store`; other responses still a `TODO.md` stage-6 item |
| OpenAPI → generated TS types with CI freshness | **TODO (deferred)** | Maintainer decision 2026-11-24; handwritten DTOs remain (`TODO.md`, `docs/API.md`) |
| Restore procedure for PostgreSQL + artifacts + config | **Recorded** | Procedure documented in `docs/OPERATIONS.md` §3; no automated restore drill is recorded |
| Liveness/readiness documented and exercised | **Partial** | `/health` used by Compose healthchecks and `health.spec.ts`; `/ready` implemented and unit-tested (`test_readiness.py`) but not wired into Compose/CI (deferred stage 6) |
| Operations runbooks for worker/DB/cache/storage failures | **Covered** | `docs/OPERATIONS.md` §6 |
| Target-hardware stress: queue pressure, worker/DB/Valkey restart, disk full, result expiry, cancellation, N concurrent large documents | **Partial (this host)** | Phase 8 ran an isolated CI-stack drill: 3 concurrent large jobs + identical-job dedupe, queued cancel → 204/cancelled, worker restart, PostgreSQL restart (after fixing transient DB error handling), Valkey `FLUSHDB`, result download 200; target hardware, disk full and controlled crash-window matrix still TODO (`TODO.md`) |
| Precision/recall corpus, TLS-bypass replacement, container hardening, branch protection | **TODO / deferred** | `TODO.md`; branch protection is a GitHub-side setting (`docs/WORKFLOW.md`) |

## 3. Commands

`front/e2e/upload-dropzone.smoke.spec.ts` verifies the shared upload contour,
file-drag highlight, nested TXT admission, reduced motion and responsive Office,
common recovery and PDF destinations in current, corporate and secret styles.
Run the existing Office entry and actual-download recovery suites alongside it;
the visual component must not bypass admission or restore automatically.

From the repository root (toolchain: `uv` for Python, `bun` for JS/TS,
`rg` for search — `docs/WORKFLOW.md`):

```sh
# Backend: lint, format check, types, offline unit + integration tests
uv run --directory back ruff check
uv run --directory back ruff format --check
uv run --directory back ty check
uv run --directory back pytest -q --cov=src --cov-branch --cov-fail-under=80 \
  --cov-report=term --cov-report=xml:coverage.xml --junitxml=test-results.xml

# Integration tests need the stand and URLs. CI sets them in ci.yaml:
#   TEST_DATABASE_URL=postgresql+psycopg://dm:ci_password@127.0.0.1:15432/dm_ci
#   TEST_VALKEY_URL=redis://127.0.0.1:16379/0
# Locally: just db-stand publishes only PostgreSQL on loopback (15433 by
# default); Valkey has no host port in infra/compose.db.yaml, so run the
# cache-integration tests inside the Compose network or publish a temporary
# loopback port. Adjust credentials to your .env.
just db-stand
just seed
TEST_DATABASE_URL=postgresql+psycopg://dm:change-me@127.0.0.1:15433/docmasker \
  uv run --directory back pytest -q

# Frontend: types, lint, format, unit tests
bun run --cwd front typecheck
bun run --cwd front lint:check
bun run --cwd front format:check
bun run --cwd front test
bun run --cwd front gen:labels   # then: git diff --exit-code -- front/src/shared/api/labels.generated.ts

# Frontend coverage gate (CI-equivalent, run from front/)
cd front && bun test --coverage --coverage-reporter=lcov && bun scripts/check-coverage.mjs 65

# Aggregators from the root
just lint
just typecheck
just test
```

Gates: backend **≥80% branch coverage** (`--cov-fail-under=80`,
`back/pyproject.toml` `[tool.coverage]`); frontend **65% line coverage**
(`front/scripts/check-coverage.mjs` over bun's lcov). Pytest uses
`asyncio_mode=auto` and `filterwarnings=error` with the scoped
`pkg_resources`/psycopg ignores (`back/pyproject.toml`). Unit tests are
deterministic and offline: no model downloads, no network.

## 4. Browser smoke and local Chrome

OCR text/structure local checks: install native Hunspell for host-side backend
tests (the app image and CI include it). Run `test_ocr_spelling.py` and
`test_pdf_table_provenance.py` plus the converter/Word/XLSX regressions. The
`ocr-text.smoke.spec.ts` scenarios require the same synthetic
`PDF_TO_DOCX_ACCEPTANCE_FILE` as PDF conversion and temporary test entry. They
verify draft-only proposals/batch preview, explicit save/cancel, source geometry,
service failure, narrow/dark layout and actual corrected DOCX/XLSX bytes.
See [OCR text review](OCR_TEXT_REVIEW.md) for private corpus replay commands.

The `smoke` project needs a running stack (no auto-start):

```sh
just prod                      # or just dev on 5001
E2E_BASE_URL=http://127.0.0.1:5001 bun run --cwd front test:e2e --project=smoke
```

On this host Chrome may be installed via a package manager shim, which
Playwright's `channel: "chrome"` does not locate by itself. Use the local-only
config (gitignored; resolve `chrome` from PATH):

```sh
cd front
E2E_BASE_URL=http://127.0.0.1:5001 \
  bunx --no-install playwright test --config=local.playwright.config.ts --project=smoke
```

CI's `production` job instead uses the bundled Chromium on the isolated CI
stack (front **15001**, back **18001**) and first verifies discovery of
`health.spec.ts`, `smoke.spec.ts`, `rerender-smoke.spec.ts`. Never run smoke
against an unprepared stack; never paste real PII into a live browser session.

## 5. Clean-install / Compose / prod-image verification

Minimum release verification (mirrors CI; `docs/WORKFLOW.md` §CI):

```sh
cp .env.example .env
just deps
just db-stand
just seed                     # Alembic 0001_jobs + jobs table check
just migrate                  # explicit migration step; just revision "msg" for new ones

# Config checks (CI `config` job)
docker compose --profile prod --profile dev config --quiet
docker compose -f infra/compose.ci.yaml config --quiet
docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:1.7.7 -color

# Quality gates from §3, then e2e against the dev stack (§4)

# Isolated production-image stack (local reproduction of CI `production`)
docker compose -f infra/compose.ci.yaml build
docker compose -f infra/compose.ci.yaml up -d --no-build --wait --wait-timeout 180 back worker front
docker compose -f infra/compose.ci.yaml exec -T back alembic upgrade head
docker compose -f infra/compose.ci.yaml restart worker
AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15001 \
  E2E_BASE_URL=http://127.0.0.1:15001 PDF_PROFILE_FIXTURE="$PWD/front/e2e/fixtures/profile.pdf" \
  bun run --cwd front test:e2e --project=smoke --project=xlsx-review --reporter=list
docker compose -f infra/compose.ci.yaml down --volumes --remove-orphans
```

Playwright runs on the host. The density checks use a one-page synthetic
PDF from the checkout when no override is given. This fixture exercises
layout only. OCR acceptance suites still require their own labelled scans.
The CI front enables the palette switch. Run the disabled palette gate on
a separate instance with the feature off. Report conditional skips separately.
Keep the default serial worker for CI to avoid exhausting the temporary
login budget. On profile-enabled builds choose attributes before analysis,
edit them via the profile button and submit the masked file and YAML in
one picker transaction. Assert the downloaded contents after restoration.

`infra/compose.ci.yaml` never loads the developer's `.env` or volumes; the
`--volumes` teardown is safe **only** for that isolated CI stack — never run it
against the dev/prod data stand. The prod image is built once and shared by
`back` and `worker` (private `jobs-data` volume). Historical results of this
full matrix are recorded in `docs/PRODUCTION_READINESS.md` and `TODO.md`;
repeat the commands above for the current branch rather than inheriting a
recorded pass. CI branch protection / `CI required` remains a GitHub-side
setting and cannot be asserted from the repository.

DOCX review coverage includes structural locator mapping across split runs,
accepted-only rewriting, source-text revalidation, opt-in sums in numeric and
Russian word forms, paired digit/word ranges, simple financial table headers,
amount residual-copy audit, and exact preview matching. The Playwright review
regression verifies that word-left boundary edits leave the proposal pending
until the separate accept action. The large-document smoke case verifies queue-backed
proposal detection and export above the synchronous paragraph threshold. Run
the existing smoke Playwright project against a running local stack to cover
the end-to-end proposal/decision/export flow.

Excel review has a separate Playwright project, `xlsx-review`. It uploads a
synthetic workbook with styles, text and numeric identifiers, checks that the
Silurus canvas actually paints original values and preview placeholders,
navigates all three stages, adjusts a full name by word and character,
and checks accepted/rejected export and restoration with YAML keys. Step 2
uses the accepted-proposal stack and the fixed footer button to accept every
pending proposal. The export test verifies that the earlier rejection is
preserved when bulk acceptance opens step 3. It also
assigns types to rows and columns outside the initial preview and compares
the result markers and keys to the download. Backend
tests cover full names under headings and in row-labelled fields, invalid or
overlapping edits, heading priority, zero padding and numeric type restoration.
The repeated-name case accepts four equal names across ordinary and hidden
worksheets with one click, checks the collapsed stack, then verifies the same
placeholder in all exported cells. Temporary-entry smoke tests verify the
welcome notice, no Telegram requests, same-origin entry and logout; unit tests
verify that restoring Telegram rejects temporary visitor cookies.
They also verify that temporary review copies can display pending replacements
and cell borders without changing the source or adding decoration to exports.
The performance regression cases verify that accepting a pending Word/Excel
proposal preserves the loaded preview and does not send another preview
request; rejecting an Excel proposal must update the real painted value.
Backend cache tests cover bounds, expiry, immutable responses, manual-assignment
reuse and fresh detection on export. Reproduce synthetic timing comparisons
with `uv run --directory back python -m benchmarks.xlsx_review --rows 1000`.
Run the browser test
against a local front with `AUTH_APP_ORIGIN` and a disposable
`AUTH_SESSION_SECRET` set to the same values in the front process and the test
process; set `E2E_BASE_URL` to that front's loopback URL. It does not use the
production Telegram session or any real document.

## DOCX money fix regressions

Run `uv run --directory back pytest -q tests/test_money_review_regressions.py`
for source/role/date/kopeck validation, direct bypass requests, exact occurrence
export checks and supported-part coverage. Use `bun run --cwd front test:e2e
--project=smoke e2e/docx-money.smoke.spec.ts` on a configured local stand for
actual downloaded DOCX, emoji/combining sequences, run boundaries and rejected
cross-container selections. Coordinates and remaining-copy rules also have
frontend unit tests. Coverage details and honest limits are in
[DOCX money review](DOCX_MONEY_REVIEW.md).

## XLSX money review MVP

`back/tests/test_xlsx_money.py` verifies source addresses, exact numeric XML
values, roles, currencies, code-point ranges, scale/locale warnings, formula
cache states (including shared followers), hidden locations and export guards.
The synthetic `front/e2e/fixtures/xlsx-money.xlsx` has pre-feature YAML and
package-part hash goldens under `back/tests/fixtures/xlsx-money-legacy*`.
The export comparison fixes only the writer's modified timestamp; every part's
content and exact YAML bytes are compared after money decisions in the same
and another workbook. Input SHA-256 must stay unchanged.
`front/e2e/xlsx-money.smoke.spec.ts` delays the real job result, verifies disabled
confirmation, first-click acceptance, independent duplicates, exact source cell
navigation and absence of money decisions in export requests. Existing XLSX
and DOCX smoke suites remain the regression baseline. See
[XLSX money review](XLSX_MONEY_REVIEW.md) for coverage and intentional exclusions.

### XLSX monetary export cycle

The full-cycle synthetic fixtures and commands are listed in
[XLSX money export](XLSX_MONEY_EXPORT.md). `test_xlsx_money_export.py` exercises
source binding, direct forged requests, overlaps and API opt-in gates;
`test_xlsx_money_full_cycle.py` checks exact numeric/text recovery, preserved
independent chart parts, old-cache removal and conservative refusals.
`test_xlsx_money_formulas.py` specifies bounded arithmetic and refusal behavior.
The Playwright cycle downloads actual XLSX/YAML and restores through the UI,
including the 100-record VAT/summary/chart fixture. Test native recalculation
on a disposable copy: saving the monetary bundle intentionally invalidates its
recovery hash. Do not count openpyxl parsing or a browser render as Excel
recalculation. Preserve actual commands, exit codes, skipped tests and engine
name in the delivery report.

## Attribute-selection regression

Use an isolated PostgreSQL/Valkey stand and writable private `JOBS_DIR`; do not
reuse a developer/production database. Fixtures in `front/e2e/fixtures` are
synthetic. The full backend run must include branch coverage; skipped tests
are not passed tests.

```sh
uv run --directory back pytest -q tests/test_review_types.py
uv run --directory back pytest -q --cov=src --cov-branch
bun run --cwd front test src/features/masking/__tests__/review-selection.test.ts
E2E_BASE_URL=http://127.0.0.1:15002 AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15002 bun run --cwd front test:e2e --project=smoke e2e/attribute-selection.smoke.spec.ts e2e/docx-money.smoke.spec.ts e2e/xlsx-money.smoke.spec.ts e2e/xlsx-money-cycle.smoke.spec.ts e2e/xlsx-delivery-progress.smoke.spec.ts
E2E_BASE_URL=http://127.0.0.1:15002 AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15002 bun run --cwd front test:e2e --project=xlsx-review
```

The new suite checks server presets/invalid sets, legacy omission, independent
variants, disabled/rejected YAML sections, manual bypass/overlap, expired
sources, stale responses, actual downloads and matching/foreign keys. Chart
checks distinguish masking sections from the unchanged technical undo patch;
check all output parts for protected value/old total/patch leakage, then verify
restored chart parts. See [REVIEW_TYPE_SELECTION.md](REVIEW_TYPE_SELECTION.md).

## Help and release-history checks

`front/src/shared/help/__tests__` validates versions, real dates, newest-first
order and explicit internal-only exceptions; renders injected synthetic entries
without component edits; checks the actual type catalogue and exact YAML warnings.
`e2e/help-center.smoke.spec.ts` covers Word/Excel unfinished review and key-preview
preservation, one modal, both tabs/Back, keyboard/Escape/focus and phone light/dark.
`e2e/welcome.smoke.spec.ts` preserves the original three-card onboarding contract.
The optional local watched-data-file acceptance test and restoration safeguards
are documented in `docs/HELP_CONTENT.md`; do not run it against production.

## Local scanned-PDF MVP

`tests/test_pdf_ocr_review.py` covers independent regions, stale/invalid
requests, no partial PDF, failed-page gates, page/pixel limits, cross-process
processing locks and PDF-only queue admission. PostgreSQL cases require the
normal disposable `TEST_DATABASE_URL`; do not run them against an application DB.
The OCR comparison/three-page fixture/pixel verifier are in
`back/benchmarks/pdf_ocr/` and keep generated inputs/results outside Git.
`e2e/pdf-ocr.smoke.spec.ts` uses actual jobs and downloads; it requires
`PDF_OCR_ACCEPTANCE_FILE` and a private local Tesseract wrapper that fails only
page3, then the wrapper must be removed. No fault injection is exposed through
an API. See [PDF OCR MVP](PDF_OCR_MVP.md) for reproduction and coverage limits.

`test_pdf_ocr_entities.py` reuses configured text detectors for all selected
types and checks pending decisions, selection/runtime identity and conflicts.
`test_pdf_to_docx*.py` / `test_pdf_to_xlsx.py` cover correction, both output
builders, source binding, pending monetary hints and shared queue admission.
`e2e/pdf-hub.smoke.spec.ts` exercises the main hub through existing Word/Excel
review, actual document/YAML/ZIP downloads and recovery with each own YAML;
provide synthetic `PDF_OCR_ATTRIBUTES_FILE` / `PDF_TO_DOCX_ACCEPTANCE_FILE`.
Run against an isolated local stack so an operator's active PDF admission slot
is not consumed or interrupted. Preserve generated files outside Git.

For a remote service, await actual PDF export readiness before starting the
next analysis. The synthetic download assertion allows 30 seconds; closing a
test browser while export is still running is not proof of native cancellation
and can leave the shared processing slot busy for the next scenario.
The profile conversion regression awaits the actual successful DOCX/XLSX
conversion response (bounded at 60 seconds) before asserting the next screen.
Do not use the default five-second UI assertion as a conversion deadline.
The OCR cell-review navigation smoke uses a synthetic `PDF_OCR_TWO_PAGE_FILE`
and checks sequential acceptance, page-scoped bulk review and preserved progress
in both destinations. Its metadata wait has a separate 120-second recognition
budget; ordinary UI actions remain bounded at 20 seconds.

### Operator profile regressions

See [the profile contract](MASKING_PROFILES.md). New cases are in
`back/tests/test_masking_profiles.py`, `front/src/features/masking-profiles/*.test.ts`
and `front/e2e/masking-profiles.smoke.spec.ts`. Set the external synthetic
`PDF_OCR_ATTRIBUTES_FILE` and `PDF_TO_DOCX_ACCEPTANCE_FILE` to include native
PDF/export/conversion checks; absence skips those cases, not a pass. Existing
picker browser regressions can run against an isolated frontend with
`NEXT_PUBLIC_MASKING_PROFILES=false`; do not change the main local or production
stack just to bypass new workflow screens.

## Local authorization regressions

Use a disposable `TEST_DATABASE_URL` and private writable `JOBS_DIR`; never point
the audit suite at an operator database. `test_security_access.py` is marked
`real_security` and retains the actual HTTP authorization dependency. Other
legacy API unit tests isolate handlers through a fixture; their count is not
a claim that every test exercises authentication. Run `test_security_storage.py`
for cleanup/credential/log boundaries and `security-access.smoke.spec.ts` for
real browser sessions, downloaded keys and Chromium preview sanitization.

## PDF covering-mask regression

`pdf-region-merge.smoke.spec.ts` requires `PDF_OCR_MERGE_FILE` pointing to the
synthetic two-address scan and an isolated temporary-entry stand. It downloads
the PDF after explicitly absorbing partial findings, checks one accepted card
and complete OCR text, rejects a forged merge request, and returns to review to
exercise editing and partial-overlap expansion. Compare downloaded raster pixels
against the canonical page plus accepted rectangles; the independent address
must remain unchanged. `test_pdf_ocr_review.py` validates atomic rejection of
missing, cyclic, rejected or undersized covering decisions. Never use an operator
document or a production database for these fixtures.

## Opt-in raster PDF recovery

Run `test_pdf_recovery.py`, `test_pdf_recovery_api.py`,
`test_pdf_recovery_jobs.py` and `test_security_access.py`; job/authorization
checks require a disposable real PostgreSQL database and isolated JOBS_DIR.
The monitored native child must run from the backend working directory.
The reversible contract, malformed/resource matrix and pixel guarantee live
in [PDF recovery](PDF_RECOVERY.md). Keep the unchanged exporter regressions.

`pdf-recovery.smoke.spec.ts` requires PDF_OCR_ACCEPTANCE_FILE,
PDF_RECOVERY_ARTIFACTS and PDF_RECOVERY_PATH plus temporary local authentication.
It uses the actual PDF entry/drop, real review, separate downloads and restored
download, and refuses foreign keys. A standalone recovery test path is only a
component-level parent substitute: common pair/ZIP picker/drop integration must
also be exercised on the combined parent before reporting product completion.
Compare decoded downloaded RGB against fetched canonical PNGs, not just HTTP
status, iframe rendering or a successful job exit. Save synthetic downloads and
screenshots only in the external task directory.

## Secret unified presentation integration

Run the secret presentation and snowfall regressions against an isolated combined
frontend and the reversible-PDF backend. Record source snapshot hashes, desktop
1920/1440 and 390px screenshots, keyboard/reduced motion, ordinary palette
restoration, common nested-target drops, real Office/PDF pair and ZIP recovery,
foreign-key refusal and mode-switch retention. A successful visual smoke alone
does not establish recovery; verify downloaded OOXML contents and PDF raster
pixels using the format workers evidence. See docs/SECRET_PRESENTATION.md.
