# Workflow (environment, quality, conventions)

Durable standards for working in DocMasker. Hot-path facts and landmines live in
`AGENTS.md`; this file is the detail behind them. When behavior changes, update
this file in the same change (see "Documentation discipline").

## Environment

1. Copy the config: `cp .env.example .env` (root — single source).
2. Dependencies: `just deps` (`uv sync --directory back` + `bun install --cwd front`).
3. Start the data stand once, in the ReportCollector pattern:
   `just db-stand` (PostgreSQL + Valkey from `infra/compose.db.yaml`), then
   `just seed` (applies Alembic to head — currently `0008_pdf_drafts` —
   and checks the job schema; idempotent). It also starts local Keycloak
   and seeds the test login from `SUPPORT_MAIL`, as described in
   `docs/KEYCLOAK.md`. `just auth-stand` starts Keycloak separately.
   `just migrate` applies migrations
   without seeding and is the **legacy host path** for developers. Required
   before any app stack or integration tests — the app does **not** start its
   own DB. Deployments migrate from the pinned prod image instead:
   `just migrate-docker` / `just migrate-docker-current` (exact commands,
   preflight, image pin and rollback: `docs/OPERATIONS.md` §2.2). The same
   image can be seeded additively with `just seed-docker` and checked read-only
   with `just seed-docker-current` (`alembic current` plus the full owner and
   document-workflow schema contract); `ALLOW_SEED=1` is mandatory for every seed, plus the
   preflight's `ALLOW_LOCAL_DB=1` for local targets. The destructive
   `just seed-docker-reset` is a separate, maintainer-approved-only recipe —
   exact gates and commands: `docs/OPERATIONS.md` §2.3. No opt-in belongs in
   `.env`.
   The optional backup sidecar is started separately with `just backup-stand`
   (daily verified dump + weekly restore drill); one-shot `just backup-now` /
   `just backup-drill` are the operator tools. Contract, RPO assumption,
   retention, off-host config and alert response: `docs/RUNBOOKS.md`.
4. Run: `just dev` (compose, profile `dev`, hot-reload via `--watch`) — starts
   `dm-back-dev`, `dm-worker-dev`, `dm-front-dev` against the existing stand.
   `just prod` starts `dm-back`, `dm-worker`, `dm-front`. PostgreSQL is the
   authoritative job store; `jobs-data` holds only artifacts. Optional
   `just strict-office-service` / `just strict-pdf-service` run the one-shot
   supervisors on the trusted host; see `docs/OPERATIONS.md`.

There are no host-run recipes for the servers (`just back` / `just front` are commented out in the `justfile`). If needed, run the backend manually with Granian: `uv run --directory back granian --interface asgi --reload --reload-ignore-dirs logs src.main:app --port 8001`. For host-run installs the `justfile` exports `UV_SYSTEM_CERTS=1` and `NODE_OPTIONS=--use-system-ca` so corporate CAs are trusted.

Ports come from the root `.env` (`BACKEND_PORT`=8001, `FRONT_PORT`=5001); they are mandatory and fail loudly if unset. The backend starts instantly — the masker is deterministic, there is no model to download and no cache volume.

CI prerequisites (once, in GitHub repo settings): push the repo, create the `main` and `dev` branches remotely (push triggers fire only for `main`/`dev` — pushes to other branches run no CI), make `dev` the default branch, and set **`CI required`** as the required status check for the protected branches. A job *named* `CI required` is not a required check by itself — branch rulesets live in GitHub repository settings. CodeQL additionally needs code scanning enabled (see "CI" below).

## Quality (what we check before delivery)

| Side | Lint | Format | Typecheck | Tests |
|---|---|---|---|---|
| back | `uv run --directory back ruff check --fix` | `uv run --directory back ruff format` | `uv run --directory back ty check` | `uv run --directory back pytest -q` |
| front | `bun run --cwd front lint` (oxlint --fix) | `bun run --cwd front format` (oxfmt) | `bun run --cwd front typecheck` (bun check) | `bun run --cwd front test` (bun test, happy-dom) |
| e2e | — | — | — | `bun run --cwd front test:e2e` (Playwright, chromium, workers=1) |

Aggregators: `just lint`, `just typecheck`, `just test`, `just e2e`.
Database recipes: `just db-stand`, `just seed`, `just migrate` (legacy host),
`just migrate-docker`, `just migrate-docker-current`,
`just seed-docker`, `just seed-docker-current`, `just seed-docker-reset`
(destructive, maintainer approval), `just revision "msg"`.
Integration tests need the stand (`just db-stand` + `just seed`) and
`TEST_DATABASE_URL` / `TEST_VALKEY_URL`. The Docker migration and seed recipes
rebuild `docmasker-back:latest` from the current tree first; there is no
image version parameter. All of them
still require a preflight-confirmed target (`ALLOW_LOCAL_DB=1` for
local/disposable stands); every seed additionally needs the host-side
`ALLOW_SEED=1` gate, and the reset needs `ALLOW_SEED_RESET=1` plus
`SEED_BACKUP_VERIFIED=1`. These are shell variables, never `.env` entries.

### Back

- `ruff` with rule `ALL` and explicit exclusions (`back/pyproject.toml`); Cyrillic `RUF001-003` allowed, docstrings optional.
- `ty check` — static type checker (**not mypy**).
- `pytest`: `asyncio_mode=auto`, `filterwarnings=error` (with a scoped ignore for the `pkg_resources` deprecation that `natasha`→`pymorphy2` emits). Tests are deterministic and offline — no model, no network.
- Test files: `test_rule_based.py` (CAPSLOCK, names, phone/email/address/org cases), `test_config.py` / `test_labels_api.py` (Phase 4 config), `test_ooxml.py` (Phase 5 OPC fixtures + manifest parity), `test_cache.py` (Phase 3), `test_errors.py` / `test_readiness.py` / `test_settings_validation.py` / `test_uploads.py` / `test_windowed.py` (Phase 6 error contract, Phase 7 windowing), `test_response_headers.py` (`/api/*` no-store on PII JSON and ZIPs), `test_storage_readiness.py` (typed 503, full/read-only probe before staging/claims), `test_mask.py`, `test_docx.py`, `test_mask_file.py` (multipart + versioned manifest), `test_unmask.py`, `test_jobs_*.py`, `test_executor.py` (`run_cpu`/`run_blocking`).
- Coverage: `--cov=src --cov-branch`; CI requires ≥80% (see `[tool.coverage]` in `back/pyproject.toml`).
- Static guard: `uv run --directory back python -m src.scripts.check_legacy_mask_path` parses every `back/src/**/*.py` and fails on any `.mask` attribute access or `getattr`/`methodcaller(..., "mask")` lookup. The deprecated quadratic `RuleBasedMasker.mask()` stays reference-only for tests/benchmarks; `test_legacy_mask_path_guard.py` proves both directions (clean tree accepted, fake call rejected).

### Front

- `oxlint --fix`, `oxfmt` (oxc formatter), `bun check` (Bun's built-in type checker; project engine **Bun ≥1.5**).
- **Attention:** `bun format` (oxfmt) may rewrite line breaks in untouched files. Review `git status` and `git diff` and preserve unrelated edits.
- Unit tests — `bun test` with happy-dom (`front/src/test-setup.ts`, wired via `bunfig.toml`); they live in `__tests__` next to the code and run from `src` only.
- `bun run --cwd front gen:labels` regenerates `src/shared/api/labels.generated.ts` from the backend's canonical `back/config/masking/labels.yaml`; CI verifies the committed file is fresh. Never edit it by hand.
- `bun run --cwd front gen:openapi` regenerates `src/shared/api/generated/openapi.d.ts` from the in-process `app.openapi()` export (`uv run --directory back python -m src.openapi_export`); `--check` verifies freshness in CI. The pinned generator is dev-only and emits types, never a client SDK or runtime dependency. Never edit the generated file by hand.
- e2e — Playwright (`front/playwright.config.ts`, `front/e2e/`). The `smoke` project hits a running stack; see below.

### e2e (Playwright)

The `smoke` project needs a running app and local Keycloak (no auto-start):
start PostgreSQL with `just db-stand`, Keycloak with `just auth-stand`, apply
migrations, then start `just prod` or `just dev`. Point `E2E_BASE_URL` at the
front origin (default `http://127.0.0.1:5001`). The current listing has 79
tests in twelve specs, including five Office scenarios, four masking-profile scenarios, seven format
and review scenarios, eight OIDC, ownership and profile checks, the `rerender-smoke`
regression, axe scans and job cancellation. CI asserts every spec is discovered.
Probe files (`*-probe*`, `probe/`) are excluded from discovery and Git. Never
run it against an unprepared stack.

Restart `just dev` after worker or masking policy changes. Compose watch syncs
the API source but the dev worker and packaged category configuration need
a rebuild. A stale worker can produce a different archive from the API.

### Live UI checks (browser)

For visual checks use the already-running dev stack — **`just dev`** (`http://127.0.0.1:5001`); compose `--watch` rebuilds on change, so no image rebuild is needed. Browser options available in this environment: **BrowserMCP**, the **built-in Orca browser** (`orca tab create --url …`, `set device --name "iPhone 12"`, `snapshot`, `screenshot`, `eval` — see the orca-cli skill), or **local Chrome via Playwright**. Prefer the dev stack over temporary prod containers; it also avoids competing for ports 5001/8001. Do not paste real PII into a live session/screenshot.

## Pre-commit (prek)

Root `prek.toml` — builtin hooks (check-added-large-files, check-merge-conflict, check-yaml, end-of-file-fixer, trailing-whitespace, mixed-line-ending `--fix=lf`, fix-byte-order-marker). `back/prek.toml` — ruff format, ruff check --fix, ty check, uv lock. `front/prek.toml` — oxfmt, oxlint, bun check, bun lock. Run on `git commit` (`prek install`). If a hook fixes something itself, re-check the diff and commit again.

### Line endings & encoding (LF, UTF-8, no BOM)

`/.gitattributes` (`* text=auto eol=lf`) normalizes every text file to LF in the index and in working copies, overriding `core.autocrlf` — so no "phantom" modifications on any OS. prek strips CRLF and BOMs on commit.

**Write files as UTF-8 without BOM.** PowerShell `Set-Content -Encoding UTF8` adds a BOM — use the file tools or Python instead.

## Languages (standard)

Language is chosen by audience — a hard rule, not a suggestion:

| What | Language | Why |
|---|---|---|
| Identifiers, variable/function names | EN | already the case |
| Code comments and docstrings (new **and existing**) | EN | code is read by agents on every task; one language beats a mix |
| Commit messages | EN | conventional headers; body keeps the Why/What/Verified structure |
| Agent documentation (`AGENTS.md`, `docs/*`) | EN | hot path: re-read every task; EN costs ~1.5–2× fewer tokens for the same meaning |
| User-facing strings: UI labels, button text, API errors shown to the user | RU | the product is for Russian users — content, not documentation. **Never translate these** |
| Future human/developer documentation | RU | read by humans, not agents |

Exact UI labels, screen/column names and error examples stay in Russian as quotations inside English prose.

## Commits (conventional)

`type(scope): short English summary` + body `Why/What/Verified`. Types: `feat`/`fix`/`refactor`/`docs`/`test`/`chore`; scope — module (`masking`, `docx`, `front`, `api`, `docs`, …). Header ≤ ~72 chars; body 3–10 lines — enough for an agent to reconstruct intent without token bloat:

```
fix(docx): keep run formatting when an entity spans several runs

Why: masking rewrote whole runs and dropped bold/size on names split
across runs.
What: replace only the covered slice of each run, back-to-front; a
multi-run entity collapses to one [LABEL].
Verified: pytest test_docx.py, ruff, ty.
```

Check `git status --short --branch` before working with Git. Preserve unrelated
and untracked work. The maintainer authorizes local commits on task-specific
`feature/*` branches created from `dev` without per-commit approval. Commit
each coherent increment as it becomes reviewable. Pushing, publishing and
merging into `dev` or `main` require separate instructions.

### Branching and commits (git-flow-lite)

```
main        ← prod. squash-merge from dev + release tag vX.Y.Z; human documentation is updated here
dev         ← integration. merge feature/* with --no-ff and keep the individual commits
feature/*   ← from dev: granular conventional commits (Why/What/Verified)
```

1. **Branches** — start one short-lived `feature/<short>` branch from `dev` for each direction or phase (ASCII, lowercase).
2. **Commits** — conventional commits: `type(scope): short English summary`. Scope — module (`masking`, `docx`, `front`, `api`, `ci`, `docs`, …). Body — three sections, enough context for an agent without token bloat (header ≤ ~72 chars, body 3–10 lines).
3. **task/feature → dev:** only after green checks and user confirmation; merge with **`git merge --no-ff <branch>`** — a regular merge commit that keeps the branch's granular history (no squash). After the merge, run the integration checks affected by the change on `dev`, then delete the local branch; never delete a remote branch without permission.
4. **Agent documentation** travels with the change. Update the matching area guide and durable specification on the task branch.
5. **dev → main:** squash-merge (release boundary, clean changelog), tag `vX.Y.Z`; human documentation is updated here. Release promotion requires explicit release approval.

### Merge checklist (into dev)

- [ ] all checks green (CI + local quality table);
- [ ] user confirmed the behavior works (for DOCX output — open the masked file; tests don't replace it);
- [ ] `AGENTS.md` and `docs/*` updated for the new behavior;
- [ ] debug files removed (probe scripts, `debug_*`);
- [ ] merge message per template `type(scope) + Why/What/Verified`.

## CI (GitHub Actions)

`.github/workflows/ci.yaml` is the single CI entry point (PRs and pushes to `main`/`dev`, manual runs, reusable release checks). Configure **`CI required`** as the required branch-protection check — it aggregates every job and there are no path filters that could leave it pending. Setting up rulesets/required checks is a GitHub-side action; the repo only documents the checklist, it cannot enable protection itself.

| Job | What |
|---|---|
| `config` | actionlint + `docker compose config` for `prod`/`dev` and `infra/compose.ci.yaml` |
| `back` | locked uv sync, ruff check/format, ty, legacy mask-path AST guard, pytest with branch coverage (real PostgreSQL + Valkey integration via job services; artifact: coverage + JUnit) |
| `front` | Bun **1.5.0 pinned** + Node 26, `next typegen`, `gen:labels` + freshness check, typecheck, oxlint, oxfmt `--check`, `bun test --coverage` + `scripts/check-coverage.mjs` gate |
| `openapi-contract` | locked uv sync + pinned Bun/Node, `gen:openapi --check` against the in-process schema export (fails on a stale generated declaration) |
| `secrets` | gitleaks over the full history (`fetch-depth: 0`); findings are reported, never allowlisted away |
| `production` | needs `config`+`back`+`front`; builds the prod images once, boots `back`+`worker`+`front` via `infra/compose.ci.yaml`, lists the smoke tests explicitly, runs Playwright `smoke`, exports images on a `v*` tag |
| `required` | `jq -e 'all(...result == "success")'` over `needs` — the branch-protection gate |

Notes:
- The backend job enforces **80% branch coverage** (`--cov-fail-under=80`); the frontend enforces **65% line coverage** via `front/scripts/check-coverage.mjs` reading bun's lcov (measured baseline 71%, threshold chosen with headroom).
- `production` builds the **backend image once** and starts it through compose together with the worker (the private `jobs-data` volume is shared); `/health` answers immediately, so the stack `--wait-timeout` is 180s. The smoke `--list` step asserts `health.spec.ts`, `smoke.spec.ts`, `rerender-smoke.spec.ts` and `hover-smoke.spec.ts` are actually discovered — a renamed file must not silently drop out of CI.
- CI ports are isolated: front **15001**, back **18001** (`infra/compose.ci.yaml` never loads the developer's `.env` or volumes).
- `.github/workflows/codeql.yaml` runs CodeQL for `javascript-typescript`, `python` and `actions` (build-mode `none`). A `visibility` job queries the GitHub API and runs the analysis **only for public repositories** — free CodeQL cannot upload from a private one. Enable code scanning in repo settings; use advanced setup, not default setup. CodeQL ≠ `CI required`.
- `.github/workflows/dependency-review.yaml` (PR dependency review) and `.github/workflows/docker-release.yaml` (publish the exact CI-tested images on `v*` tags) mirror the other two repositories. The backend CI job sets `DATABASE_URL` as well as `TEST_DATABASE_URL`: Alembic reads the former, pytest the latter.
- `.github/dependabot.yaml` — weekly updates for actions, docker, uv and npm (patch bumps ignored for deps).

Local reproduction of the `production` job: build the images (`docker compose -f infra/compose.ci.yaml build`), start them (`docker compose -f infra/compose.ci.yaml up -d --no-build --wait --wait-timeout 180 back worker front`), then `E2E_BASE_URL=http://127.0.0.1:15001 bun run --cwd front test:e2e --project=smoke`. Tear down with `docker compose -f infra/compose.ci.yaml down --volumes --remove-orphans`.

### Nightly heavy suite (`.github/workflows/nightly.yaml`)

Heavy, report-oriented checks run off the per-PR path. Triggers: `schedule`
(`13 4 * * *` = **04:13 UTC daily**) and `workflow_dispatch`. The slot is
off-peak for the European working day and clear of the 02:00 UTC PostgreSQL
backup, the Sunday 03:00 UTC restore drill, Monday 03:23 UTC CodeQL, and the
sibling repos' 03:17/03:47 UTC nights. Scheduled runs execute only from the
default branch; `workflow_dispatch` can run any branch. **A real scheduled
night cannot be observed until the workflow is merged/pushed to the default
branch — never claim one passed from a local check.**

The nightly is **not** part of `CI required`: it has no aggregation job and
every job name is prefixed `Nightly`, so it cannot shadow the exact
`CI required` check emitted by `ci.yaml`. `ci.yaml` and branch protection are
untouched. Concurrency group `nightly-heavy-suite` with
`cancel-in-progress: false` keeps one run at a time without cancelling an
expensive run already in progress.

| Job | What | Artifact (7-day retention) |
|---|---|---|
| `Nightly workflow and Compose validation` | pinned `rhysd/actionlint:1.7.12`, both compose configs, internal port bindings | — |
| `Nightly backend coverage` | locked uv on Python 3.15, ruff/ty/legacy guard, Alembic on disposable PostgreSQL 19 + Valkey 8, full pytest with ≥80% branch coverage; sets `TEST_DATABASE_URL` and `DATABASE_URL` (Alembic) plus `TEST_VALKEY_URL` | `nightly-backend-reports` (coverage.xml, JUnit XML, coverage-data) |
| `Nightly frontend coverage` | pinned Bun 1.5.0 + Node 26, typegen and generated-file freshness, typecheck/lint/format, `bun test --coverage` + `scripts/check-coverage.mjs 65` | `nightly-frontend-coverage` (lcov) |
| `Nightly OpenAPI freshness` | `gen:openapi --check` against the in-process schema export | — |
| `Nightly dependency security and freshness (report-only)` | `pip-audit` on the exported **locked runtime** set (`uv export --no-dev` + `--no-deps`), `bun audit`, `uv tree --outdated`, `bun outdated` | `nightly-dependency-reports` (JSON/text + exit codes) |
| `Nightly gitleaks (existing green gate)` | full-history gitleaks, reused verbatim from `ci.yaml` | — (summary only) |
| `Nightly production image smoke` | builds the exact prod images with separate `*-nightly` GHA cache scopes, boots `back`+`worker`+`front` through `infra/compose.ci.yaml`, migrates, asserts smoke discovery, runs Playwright `smoke` against the tested image on loopback 15001; `if: always()` log collection and `down --volumes --remove-orphans` | `nightly-browser-and-container-reports` (Playwright report, test results, container logs) |
| `Nightly one-off Docker migration smoke` | builds the prod backend image, runs the preflight + one-off `alembic upgrade head` through the included `migration` profile against a throwaway schema in a fresh CI Postgres service (`alembic current` before/after and the full schema contract, `DROP SCHEMA ... CASCADE` in `finally`); never touches `dm_ci`/`dm_test` or a production DB | — |
| `Nightly one-off Docker seed smoke` | builds the prod backend image, installs pinned `just`, runs `just seed-docker` twice (idempotency) with `ALLOW_SEED=1` / `ALLOW_LOCAL_DB=1` against a throwaway schema, asserts `0008_pdf_drafts` and the owner/workflow schema contract via `just seed-docker-current`, drops the scratch schema in `if: always()`; never seeds a production DB and adds no required PR check | — |

Only synthetic CI fixtures are hardcoded: loopback `127.0.0.1` service URLs,
`ci_password`, `ci_cache_password` and `ci-only-cache-secret-…`. They are
copied from `ci.yaml`, are not production credentials, and no deployment URL
or real secret is stored in the repository.

**Security policy (day one):** `pip-audit` and `bun audit` are **report-only** —
their exit codes are written to `reports/scan-status.txt` and the job summary,
and the step always exits 0, so a nightly cannot silently become a new merge
gate. Promoting either scan to blocking requires triaging the baseline and an
explicit maintainer decision — a local day-one run already flags the
deliberately pinned `setuptools<81` (fix versions ≥83), which would break
`pkg_resources` on Python 3.15 (`back/AGENTS.md` landmine 1). `gitleaks` is the
exception: it is already a green per-PR gate in `ci.yaml`, so it stays
blocking, unchanged.

**Failure routing:** no workflow in this repository or
the two sibling repositories (`ReportCollector`, `excel_loader`) has a
notification step, a `workflow_run` completion handler, a repository webhook
or an Actions alert rule. `infra/alertmanager/` renders SMTP recipients only
from `.env` for **monitoring-stack** alerts; it has no GitHub Actions input.
A failed night is therefore visible through **GitHub UI notifications only**
(watch/participate/e-mail settings for Actions runs). The exact missing wiring,
should mail/Alertmanager delivery be wanted, is: a repository secret holding
the notification endpoint (no such secret exists here and none is invented by
this change), a final `if: failure()` notification step or a repo-level
`workflow_run`/webhook handler, and an Alertmanager receiver/route plus a
Prometheus rule or a standalone sender to consume it. Until a maintainer
decides and supplies those pieces, the GitHub run page is the single source of
nightly status — do not claim e-mail delivery.

## Definition of done

- [ ] quality checks green: back — typecheck + lint + tests; front — typecheck + lint + tests
- [ ] CI green (`CI required`) for the pushed branch/PR
- [ ] behavior verified by hand where tests can't see it — open the masked `.docx` for formatting fidelity; sanity-check the masker on real Russian text (names, addresses, orgs)
- [ ] `AGENTS.md` and the matching `docs/*` file updated for the new behavior
- [ ] no debug artifacts left behind (`debug_*`, `*-probe*`, stray `.mjs`/`.cjs`)
- [ ] commit message is a conventional commit + Why/What/Verified

## Documentation discipline

- **Documentation is part of the change.** Behavior, API, config, timings or a
  landmine changed → update the matching per-area `AGENTS.md` and the
  corresponding `docs/` file in the same change. Topic homes: `docs/API.md`
  (HTTP contract), `docs/MASKING_CONFIGURATION.md` (keys/masking configuration),
  `docs/PERFORMANCE.md`
  (benchmarks/limits), `docs/WORKFLOW.md` (process/CI), `docs/ARCHITECTURE.md`
  (system/pipeline), `docs/DOCX_SUPPORT.md` (OOXML coverage),
  `docs/RUNBOOKS.md` (PostgreSQL backup/restore, off-host, alert response),
  `docs/adr/`
  (decisions), `TODO.md` (living status).
- **Record a landmine immediately** when you hit it — one line in the relevant
  per-area guide (`back/AGENTS.md`, `front/AGENTS.md`, `infra/AGENTS.md`). Easy
  to lose by delivery time. The root `AGENTS.md` is only a short index and must
  not accumulate landmines again.
- **Docs are durable, not a changelog.** State how things are now; dates and
  "removed on …" belong in commit messages. Exact Russian quotations are the
  exception — keep them to map docs to the UI.
- **One home per fact.** A fact lives either in a per-area `AGENTS.md` (hot
  path) or in `docs/` (detail) — never duplicated, so the two cannot drift.

### Deprecation policy

No timed compatibility window is declared — breaking removals are loud (e.g. `MASK_LABELS` fails startup, `docs/adr/0001`). The legacy JSON answer of `GET /metrics` was removed the same way: no "one release with a notice" shim, because a timed window would contradict this policy (current contract: `docs/API.md` §`GET /metrics`; the scrape path stays for Prometheus). When a deprecated helper must stay as a test/benchmark reference, mark it with `warnings.warn(..., DeprecationWarning, stacklevel=2)` and add a static guard that fails CI if production code uses it. `RuleBasedMasker.mask()` is the current case: deprecated renderer kept for reference, guarded by `src/scripts/check_legacy_mask_path.py`; `mask_text` remains the production path.

## Working principles

- **When in doubt, ask the maintainer — do not guess.** If a product, config or
  process decision is ambiguous (semantics, versions, naming, what to commit),
  stop and ask; a wrong silent guess costs more than a short question. Safe,
  reversible technical choices may proceed and be documented, but anything with
  product or convention weight needs an answer first.
- **Tooling preference: use ripgrep (`rg`) over grep, `uv` over bare Python, and
  `bun` over node.** `rg` — every code/doc search; `uv run --directory back …` —
  any Python execution (the interpreter is uv-managed, do not call `python`
  directly); `bun` — package management, scripts and TS/JS execution (do not
  call `node`/`npm`/`npx` outside containers). This keeps one toolchain per
  language and avoids drift with the lockfiles.
- **Minimal changes:** edit existing files; follow the file's style and the project's vocabulary (HeroUI v3 slots, the existing masking pipeline) — don't invent parallel patterns.
- **Precision over recall on names, measured not guessed.** The natasha guard (given name + surname/patronymic) and the address/org heuristics are empirical (see `docs/ARCHITECTURE.md`); change one rule at a time and back it with a test case.
- **Check before delivery** with the quality table above.
- **Sync into a running dev stack by restarting with `just dev`** (compose `--watch`), never by `docker cp`.
