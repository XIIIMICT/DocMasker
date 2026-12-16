# DocMasker Architecture

Sensitive-information masking in text via a deterministic rule-based pipeline. Monorepo: `front/` (Next.js), `back/` (FastAPI), `docs/`. Topic docs: `docs/API.md` (HTTP contract), `docs/MASKING_CONFIGURATION.md` (keys/profiles), `docs/PERFORMANCE.md` (benchmarks/limits).

## System diagram

```
Browser ── http://<host>:5001 ──► front (Next.js, dev: bun dev / prod: standalone)
                                   ├── /            → the single masking page
                                   └── /api/health  → healthcheck
                                   └── /api/mask    → server-side proxy (text)
                                   └── /api/mask-file → server-side proxy (DOCX)
front ── BACKEND_INTERNAL_URL ──► back (FastAPI/Granian, :8001)
                                     ├── POST /api/mask        → masker → masked text + stats + keys
                                     ├── POST /api/mask-file   → masker → ZIP (masked .docx + keys)
                                     ├── POST /api/unmask      → keys → restored text
                                     └── POST /api/unmask-file → masked .docx + keys → ZIP (restored .docx + manifest)
```

The browser talks only to the front origin; the front proxies `/api/mask` to the back server-side, so there is **no CORS for the browser** (CORS is configured on the back only for direct dev access, e.g. curl). Before listening, API startup warms each thread-local detector in the bounded CPU pool. This uses a fixed synthetic sample and shifts a small part of detector initialization from the first request to startup.

DOCX and XLSX review keep proposal origin (`automatic` or `manual`) and an
operator-correction flag only in frontend state. Step 3 displays per-document
counts for automatic findings, manual corrections/additions and decisions,
with an optional entity-label breakdown. These are workflow counts, not
precision/recall or confidence estimates. The UI metadata is excluded from API
payloads, and the summary does not send or persist source text or entity values.

## Services and compose profiles

`compose.yaml` (name: `docmasker`) defines the **application** pairs only:

| Service | Container | Profile | What |
|---|---|---|---|
| `back` / `back-dev` | `dm-back` / `dm-back-dev` | prod / dev | FastAPI on Granian, port `BACKEND_PORT` |
| `front` / `front-dev` | `dm-front` / `dm-front-dev` | prod / dev | Next.js standalone (prod) or `bun dev` (dev, hot-reload), port `FRONT_PORT` |
| `worker` / `worker-dev` | `dm-worker` / `dm-worker-dev` | prod / dev | `python -m src.jobs.worker`, polls the PostgreSQL queue |

PostgreSQL and Valkey are in `infra/compose.db.yaml` (included from
`compose.yaml`) and are started **separately** with `just db-stand` — the
ReportCollector pattern. App services have no `depends_on` for them;
`just seed` / `just migrate` create the `jobs` schema explicitly before the
stack starts. `DATABASE_URL` is built from `POSTGRES_*` components: `.env`
uses `POSTGRES_HOST=localhost`/`POSTGRES_PORT=15433` for host-side seed and
migrations, compose overrides it with `POSTGRES_HOST_DOCKER` (service name) for
`back`/`worker` (ReportCollector pattern). `VALKEY_URL` is overridden by compose
for containers.

Key point: **ports and hosts are set once in the root `.env`** and spread into the Dockerfiles (build-arg `PORT`/`BACKEND_PORT`), port publishing, healthchecks, and internal URLs. All mandatory (`:?` in compose — fails with a clear error instead of staying silent). `BACKEND_INTERNAL_URL` is derived from the service name + `BACKEND_PORT` (e.g. `http://back-dev:8001` in dev).

## Toolchain versions (canonical)

This table is the single source of truth for versions. It separates the
manifest constraint from the lock-resolved version, the CI version and the
Docker/production runtime. When a doc mentions a version, it must agree with
this table. Python 3.15.0 is the current stable release (final 2026-10-09,
bugfix support until ~2028-10); the backend targets it explicitly.

| Component | Manifest constraint | Resolved (lock/host) | CI | Docker / production runtime |
|---|---|---|---|---|
| Python | `==3.15.*` (`back/pyproject.toml`, `uv.lock`) | 3.15.0 (uv-managed) | 3.15 (`setup-uv` python-version) | builder `uv:python3.15-alpine`, runtime `python:3.15-alpine` |
| uv | — | 0.13.8 (host) | `astral-sh/setup-uv@v10.0.1` | `ghcr.io/astral-sh/uv:python3.15-alpine` (floating tag) |
| Bun | `engines >=1.4` (`front/package.json`) | 1.4.4 (host) | `setup-bun@v2` bun-version `1.4` | `oven/bun:1.4-slim` (build) |
| Node.js | — | 26.13.1 (host) | `setup-node@v7` version `26` | `node:26-alpine` (prod runtime, `node:26` in CI) |
| FastAPI | `>=0.165.0` | 0.165.0 | — | — |
| natasha | `>=1.6.0` | 1.6.0 | — | — |
| phonenumbers | `>=9.0.44` | 9.0.44 | — | — |
| python-docx | `>=1.2.0` | 1.2.0 | — | — |
| python-multipart | `>=0.0.34` | 0.0.34 | — | — |
| pydantic / pydantic-settings | `>=2.16.3` (settings) | 2.14.4 / 2.16.3 | — | — |
| py-yaml12 | `>=0.2.1` | 0.2.1 | — | — |
| granian | `>=2.8.9` | 2.8.9 | — | ASGI server in both Docker stages |
| setuptools | `>=80.0.0,<81` | 80.10.2 | — | — |
| ruff | `>=0.17.6` | 0.17.6 | — | — |
| ty | `>=0.0.107` | 0.0.107 | — | — |
| pytest / pytest-asyncio / pytest-cov | `>=9.2.0` / `>=1.4.0` / `>=7.1.0` | 9.2.0 / 1.5.0 / 7.1.0 | — | — |
| Next.js | `16.4.6` (pinned) | 16.4.6 | — | — |
| React / ReactDOM | `19.3.1` (pinned) | 19.3.1 | — | — |
| @heroui/react, @heroui/styles | `^3.2.8` | 3.2.8 | — | — |
| docx-preview | `^0.4.1` | 0.4.1 | — | — |
| jszip | `^3.10.2` | 3.10.2 | — | — |
| undici | `^8.13.1` | 8.13.1 | — | — |
| Tailwind CSS / @tailwindcss/postcss | `^4.3.5` | 4.3.5 | — | — |
| TypeScript | `^7.0.2` | 7.0.2 | — | — |
| oxlint / oxfmt | `^1.94.0` / `^0.79.0` | 1.94.0 / 0.79.0 | — | — |
| @playwright/test | `^1.65.1` | 1.65.1 | — | — |

### Known configuration mismatches (as of 2026-11-22)

1. **TLS verification is bypassed for dependency installs — maintainer decision.**
   `back/Dockerfile` deps stage runs `uv sync --allow-insecure-host pypi.org
   --allow-insecure-host files.pythonhosted.org`; `front/Dockerfile` base stage
   sets `NODE_TLS_REJECT_UNAUTHORIZED=0` (build/dev stages only — the Node
   production runtime does not inherit it); the host `justfile` exports
   `UV_SYSTEM_CERTS=1` and `NODE_OPTIONS=--use-system-ca`. Accepted as the
   corporate-proxy workaround (mirrors ReportCollector, where the same setup
   works for uv and bun). The `node` prod runtime verifies TLS normally. If a
   corporate CA becomes available, replace the bypasses with
   `NODE_EXTRA_CA_CERTS` / system trust store.
2. **Git/CI topology diverges from the workflow docs.** Origin currently holds
   only `feat/demasking`; `main`/`dev` exist locally. CI push/PR triggers fire
   only for `main`/`dev`, so pushes to other branches run no CI. The job named
   `CI required` is not a required check by itself — branch rulesets live in
   GitHub repository settings and cannot be verified from the repo.

Resolved (kept for the record): the frontend prod container now runs as the
unprivileged `node` user, and compose prod publishes the backend port to
loopback only (`127.0.0.1:$BACKEND_PORT`), so the API is no longer reachable
from the network directly.

## Environment variables (root `.env`, single source)

Mandatory:
- `BACKEND_PORT` (8001), `FRONT_PORT` (5001) — single sources for ports; `BACKEND_HOST`/`BACKEND_HOST_DEV` (`back`/`back-dev`) name the services in the compose networks.
- `AUTH_APP_ORIGIN` — canonical public app origin. Telegram OIDC uses it to bind the callback URI and sign session issuer claims. Use the HTTPS origin in production.
- `TELEGRAM_BOT_TOKEN` — bot API secret used server-side for Login Widget signature verification, admin notifications and approval callbacks.
- `TELEGRAM_BOT_USERNAME` — public username of the bot used by the Telegram Login Widget.
- `TELEGRAM_ADMIN_ID` — numeric Telegram ID authorized to approve/reject; must match the callback sender ID.
- `TELEGRAM_WEBHOOK_SECRET` — secret-token header Telegram must include on bot webhook requests.
- `AUTH_BRIDGE_SECRET` — shared private secret between Next.js and FastAPI for approval-state calls.
- `AUTH_SESSION_SECRET` — random signing key of at least 32 characters for the eight-hour session cookie.
- The `auth_accounts` table stores only Telegram numeric IDs and approval state. First login waits for admin approval; later logins are allowed automatically.

Masking:
There is no env-var label override: `MASK_LABELS` was removed with the
profile registry (setting it now fails backend startup). Entity types come
from the single canonical catalogue `back/config/masking/labels.yaml` —
see `docs/MASKING_CONFIGURATION.md` and `GET /api/labels`.

## Masking pipeline (`back/src/masking/`)

Deterministic, rule-based: `natasha` (morphology/rules) + `phonenumbers` + regular expressions. No model, no PyTorch, no network at runtime.

- `rule_based.py` — `RuleBasedMasker`, the core. Runs detectors in a fixed order (**emails → links → phones → SNILS → Russian passports → persons → addresses → organisations**), merges all spans into one non-overlapping set (start asc, length desc, score desc, detector order — see `_merge_spans`) and rewrites the text once, back-to-front, so offsets stay valid. All curated vocabulary and `always_mask`/`never_mask` exceptions come from the immutable config snapshot, not from Python literals. Currency amounts remain opt-in for review.
- Review proposals carry a `dictionary_match` flag for same-type spans matching configured `always_mask` values. It is used only for reviewer highlighting and counts; it does not imply confidence or alter detector decisions.
- The protected frontend route `POST /api/exceptions/proposals` sends an operator's explicitly approved organization-name rule request to the configured administrator through Telegram and optional SMTP. It sends only the selected value, type and reason; other entity types are rejected so personal identifiers cannot enter the global dictionary flow. It does not store requests or write configuration. The administrator applies an approved request to private YAML and restarts the service.
- `config.py` (`masking/config.py`) — typed loader for `back/config/masking/`: one immutable, startup-validated snapshot (`labels.yaml` + lexicons + private `exceptions.yaml`). Its non-reversible digest is part of the cache key. Invalid YAML / duplicate / conflicting / unknown values fail startup; `python -m src.masking.validate_config` validates without the app. The legacy `Профиль` keys marker is ignored on read (§5.2).
- `detectors.py` — the detector registry: a stable id + reported label + the `RuleBasedMasker._find_*` provider it invokes. Adding a label = one provider method + one registry entry.
  - *Emails* — a regex covering subdomains and `+`/`.` local parts.
  - *Links* — a regex for any `scheme://…` URL (`http`, `https`, `ftp`, …) with host, path and query; trailing sentence punctuation is trimmed.
  - *Phones* — `phonenumbers.PhoneNumberMatcher(text, "RU")`, so `+7 …`, `8 …` and parenthesised forms are all recognised.
  - *Persons* — `natasha.NamesExtractor`; a match is kept only when the fact has **both** a given name and a surname/patronymic **and** both tokens are plausible proper names (natasha's dictionary carries a `Name`/`Surn`/`Patr` grammeme and the token is capitalised). That drops the extractor's two-word false positives such as `из Сторон` or `Оператор ЭДО`. A FIO relaxes the surname guard (rare surnames like `Поповцев`/`Старухин` are not in natasha's dictionary, including the two-part `Старухин Александр`), and a role-prefixed FIO is recovered from the original text (`Секретарь Т.Ф. Гилязов` → masks `Т.Ф. Гилязов`), because natasha attaches the role as the surname and splits the span; see `back/AGENTS.md` landmine 4.
  - *Addresses* — `natasha.AddrExtractor` yields one match per component; adjacent components are glued into a single `[ADDRESS]` span. A span is kept only if it carries an address keyword (`г.`, `ул.`, …) or mixes letters with digits — a digit-only run (`270023`) is **not** an address. Because Natasha can split house/apartment parts, the explicit context marker accepts labels such as `адрес регистрации:` and restores the entire value through the house/flat. A value introduced by `адрес:` is extended to its sentence boundary, except it is truncated before a recognized legal-form prefix; the organization detector then masks that organization separately. A period after a known address abbreviation like `г.` is not treated as a sentence boundary.
  - *Organisations* — no `OrganisationsExtractor` exists in natasha 1.6, so they are matched in two ways. Abbreviated legal forms (`ООО`, `АО`, `ПАО`, `ИП`, …) are a regex: prefix + optional punctuation + the following name, quoted with any of `"" «» „“ “” ‘’ '' <>` (the quotes are part of the mask) or a capitalised word chain. Case-insensitivity applies to the legal prefix only; the capitalised-name pattern stays case-sensitive so lower-case prose after an all-caps brand does not get swallowed. Spelled-out legal forms (`Акционерное общество`, `Общество с ограниченной ответственностью`, `Публичное/Закрытое/Открытое акционерное общество`, `Индивидуальный предприниматель`, `Унитарное предприятие`) are matched **lemma-wise**: natasha lemmatises each word of the form once (`_ORG_FULL_FORMS`) and a text token counts when its lemma is equal or close enough (`_ORG_LEMMA_RATIO`), so **any grammatical case** (`Акционерным обществом`, `Общества с ограниченной ответственностью`) and small typos (`акциноерным`) match without a hand-written case table. A trailing name (quoted, quotes included) is absorbed; the form alone is masked when there is no name. A second regex covers `организация/компания/… <Name>`.
  - `get_masker()` caches a masker per thread because Natasha extractors keep mutable parser state. API startup warms every bounded CPU-executor thread; worker startup warms every job thread with a fixed synthetic sample. Each thread loads an in-memory morphological dictionary (`MorphVocab`), so startup memory scales with pool size. There is one configuration; `RuleBasedMasker.for_labels(...)` is a test-only label subset.
- `service.py` — thin orchestration: `mask_document` runs the masker over a `MaskRequest`; `mask_text` performs the back-to-front `[LABEL_N]` rewrite (numbers are assigned left-to-right first, so they follow document order).
- `mapping.py` — `MaskKeys`, the demasking keys. Every masked entity becomes a numbered placeholder `[LABEL_N]` and its original value is recorded. **The numbering is per label, in document order**, and entities are keyed by their exact text: the same string repeated (a phone mentioned twice) reuses one placeholder and yields **one** key, while different wordings (`АО «Росхим»` vs `Акционерного общества «Росхим»`) stay separate keys — only then is the original case form restored exactly. `format_keys_yaml_with_marker` writes a single legacy `Профиль` marker ahead of the Russian sections; `parse_keys_yaml`/`validate_keys_yaml` read both that shape and the legacy envelope-less one. Version/profile-version keys are not written or read - the pre-prod v2 envelope was retired. Section titles resolve against the canonical `labels.yaml` catalogue, so restoring never needs a producing profile. `placeholders_from_document` reverses a parsed keys file into a placeholder→value map for restoring.
- `schemas.py` — `MaskRequest{text}`, `MaskResponse{text, stats, keys}`, `MaskStats{total, occurrences_by_label, unique_by_label}` (aggregates only — raw entity values/offsets never leave the API), `LabelsResponse` (the `GET /api/labels` payload), `UnmaskRequest{text, keys}`, `UnmaskResponse{text}`. `keys` is the demasking YAML (empty string when nothing was masked).
- `docx_service.py` — thin facade over `ooxml/package.py`. Phase 5 replaced the
  python-docx run-level traversal with an **OPC-aware, namespace-independent
  transformer**: `[Content_Types].xml` + relationship files locate every
  text-bearing part (body, tables, all header/footer variants, footnotes,
  endnotes, comments, tracked deletions, text boxes, content controls, core/app
  properties, alt-text attributes and external hyperlink targets). XML is parsed
  securely (`defusedxml.lxml`), text nodes are grouped per logical paragraph,
  masked/restored back-to-front with one document-wide `MaskKeys`, and only
  modified ZIP entries are re-serialized — unrelated entries survive
  byte-for-byte. Genuinely unprocessable embedded objects are a strict error,
  not a warning. See `docs/DOCX_SUPPORT.md`.
- `router.py` — `GET /api/labels`, `POST /api/mask`, `POST /api/mask-file`, `POST /api/unmask`, `POST /api/unmask-file`; inputs over the configurable thresholds are redirected to the job queue with 202 (ADR-0002).
- `xlsx_service.py` — uses `openpyxl` for workbook reading and writing. It
  provides a bounded detector-free preview before review, then scans text and
  column-labelled numeric identifiers across workbook sheets with the existing
  detector and returns worksheet and cell coordinates for review. Masking
  rewrites approved spans with the existing YAML key allocator and records
  numeric type information in XLSX keys comments. Temporary review copies are
  also generated with `openpyxl`; see `docs/API.md` for scope and preview
  details. Preview requests reuse source-bound automatic detections from a
  bounded process-local metadata cache; exports always run source validation
  and detection again. See `docs/PERFORMANCE.md` for cache limits and benchmarks.
- `jobs/` — durable job execution (ADR-0002 / PostgreSQL substrate ADR-0003): `models.py` (status/phase), `schema.py` (SQLAlchemy `jobs` table + allowed transitions), `repository.py` (pooled sync SQLAlchemy 2 + psycopg 3: staging/enqueue, `FOR UPDATE SKIP LOCKED` claim with a fresh `uuid4()` fencing token, leases/heartbeat, bounded queue → 429, retry/TTL/cancel), `migrations/` (Alembic `0001_jobs`), `storage.py` (atomic id-scoped artifact spool), `routing.py` (threshold + shared enqueue), `api.py` (`/api/jobs` contract), `dependencies.py` (process-wide repo/store). Integration tests require a real PostgreSQL (`TEST_DATABASE_URL`).

The canonical catalogue reports `person, phone, email, link, organization, address, amount, snils, passport_ru, bank_details` with Russian section titles (in keys-file order): `Физлица, Номера телефонов, Email, Ссылки, Организации, Адреса, Суммы, СНИЛС, Паспорт РФ, Банковские реквизиты`. The frontend consumes a generated TypeScript copy (`front/scripts/gen-labels.mjs`, CI checks freshness); there is no `profile_id` and no profile selector.

## API (back, prefix `/api`)

Full request/response schemas, headers, status codes and the job contract —
`docs/API.md`. Summary:

- `GET /labels` — the single canonical label catalogue (`schema_version`, `labels[{id, title}]` in keys-file order). Read-only runtime source for the frontend's generated catalogue.
- `POST /mask` — body `{"text": "..."}` → `{"text": "<masked>", "stats": {"total": 2, "occurrences_by_label": {"person": 1, …}, "unique_by_label": {…}}, "keys": "<YAML>"}`. 422 for empty/whitespace text.
- `POST /mask-file` — multipart field `file` (.docx or .xlsx) → a **flat ZIP** (`Content-Disposition: attachment`, `application/zip`, `Cache-Control: no-store`) holding the masked file, compatible YAML keys and `manifest.json`. DOCX may use the durable job path; direct XLSX masking remains synchronous. All statistics/coverage live in the versioned manifest — no `X-Masked-*` headers. The front unpacks and validates the archive.
- `POST /unmask` — body `{"text": "...", "keys": "<YAML>"}` → `{"text": "<restored>"}`. The keys are validated by `validate_keys_yaml` first: empty/malformed YAML, unknown sections, non-list sections, empty values, duplicate values or a duplicated section name all fail with **422** and a Russian `detail`. Unknown placeholders in the text are left as-is.
- `POST /unmask-file` — multipart fields `file` (masked .docx or .xlsx) and `keys` (YAML as a form field) → a **flat ZIP** holding the restored file and `manifest.json` (with `statistics.unused_keys` — PII never rides in headers). DOCX uploads use OPC/ZIP validation; XLSX uses the synchronous workbook path.

Both file operations use the **same archive builder and manifest serializer** in sync and job paths (§7); text jobs return the exact canonical `MaskResponse` / `UnmaskResponse` in `result.json`.
- `GET /health` — liveness probe used by the Docker healthcheck; `ok` after startup has warmed each thread-local API detector.
- `GET /ready` — readiness probe (Phase 6): verifies PostgreSQL; `503` with a
  sanitized Russian reason when the store is unavailable.
- `GET /metrics` — coarse safe counters (`active_jobs`, cache hits/misses/…),
  no PII; degrades instead of 500 on a DB/cache outage.

Errors use the stable envelope `{code, detail, request_id}` + `X-Request-ID`
header (Phase 6 §8.1); `detail` stays Russian and is shown in red inside the
result TextArea. No traceback/path/DB message/PII/keys ever leaves the API.

## Execution model / event-loop safety (Phase 6, §10)

- `masking/executor.py` keeps **two separate bounded pools**: `run_cpu`
  (`JOBS_CONCURRENCY * 2` slots, overflow → 429) for natasha/OOXML work and
  `run_blocking` (`DB_POOL_SIZE + DB_MAX_OVERFLOW` slots) for short
  DB/Valkey/ZIP/filesystem calls. No synchronous DB/ZIP/XML/hash/fs call runs
  directly in an `async def` route.
- Sync file endpoints validate the hard byte limit **before** any ZIP/XML
  paragraph-count heuristic; `jobs/routing.py::count_docx_paragraphs` uses an
  incremental `lxml.iterparse` over `ZipExtFile` (no `archive.read()` of a huge
  XML part).
- `jobs/api.py::submit_job` streams multipart uploads into a private temp file
  with a real byte counter, validates from the path and streams into the spool;
  `/api/jobs/{id}/result` uses `FileResponse`. Cleanup is exception/abort-safe.
- `GET /health` stays responsive during CPU/DB/ZIP work; `/ready` and `/metrics`
  do their DB calls on the IO pool.

## Front (`front/src/`)

The authenticated application header includes `WelcomeGuide`, a controlled
HeroUI Modal with three illustrated onboarding stages. It opens on application
mount and can be reopened through the header at any review step. Dismissal is
component-local and never writes document data or an account preference. Its
responsive Card layout and SVG illustrations use semantic theme tokens.
User instructions: [Русский](USER_GUIDE.ru.md) / [English](USER_GUIDE.en.md).

- `app/page.tsx` — thin server component: reads `SUPPORT_MAIL` and renders the client `MaskerPage` (`app/masker-page.tsx`). Client component with two top-level modes («Маскировка» / «Демаскировка»). The switcher lives **inside the brand** (`shared/ui/brand.tsx`): the brand is followed by a clearly labeled «Режим: …» dropdown button; the menu opens on hover or press and contains the two radio-style mode choices. The existing «Инструкция» opens the operator guide; the retired Info button, inline mode banner and auto-collapse timer are removed. DOCX review puts final DOCX, recovery keys, ZIP, print, and email-draft actions together in step 3; its header keeps the file name, review status, and mode/theme controls. The theme switcher and the contact button sit at the header's right edge. Two panes below. Every mode owns its own state slice (`Record<AppMode, ModeState>`), so switching modes swaps the visible draft without losing either one. Since stage 5 the client logic is decomposed: `app/masker-page.tsx` is only a thin view, state/handlers live in `features/masking/use-masker-workflow.ts`, panes in `shared/ui/panes.tsx`, pure API adapters in `shared/api/mask-helpers.ts`, types/constants in `features/masking/types.ts`.
- `proxy.ts` is the Next.js authentication gate. It allows the public health endpoint, `/login` and `/login/alternative`, Telegram OIDC start/callback, logout and the secret-checked Telegram webhook; all other pages and `/api/*` endpoints require a valid signed session cookie. `auth/telegram/` performs the OIDC redirect, code exchange, callback and first-login approval request; `shared/auth/telegram.ts` validates the Telegram ID token and signs the short-lived session. Both login pages use the same Telegram login flow; `/login/alternative` presents the neon Kashtanka artwork.
- `features/masking/exception-request-action.tsx` presents a consent-gated organization rule request for `always_mask` or `never_mask`. The server route sends the selected value, canonical type and reason to the admin Telegram and optional email only; no source document, filename or context is attached. This is a notification flow, not a user-facing exception editor or admin CRUD surface.
- The upload screen has one Word / Excel entry next to «Инструкция» in both modes. Its shared file input and drop handler accept `.docx` and `.xlsx` and route automatically to existing format review/restoration; masking also retains text input and `.txt`. PDF / scans remains a separate masking entry. Switching entries preserves drafts; unsupported files report an error before resetting a valid source. Review shows the actual source format and filename. PDF-converted Office files retain their source-bound imported profile/context and enter the same existing review. Parsers, selection profiles, monetary opt-in, decisions, exports and recovery remain format-specific.
- Recovery uses one multiple-file picker/capture-phase source pane for a document plus YAML or a downloaded ZIP. Bounded shared admission routes Office/text to existing unmask handlers and supported PDF pixel keys to the persistently mounted controlled `PdfRecovery`; it never parses PDF patches as Office mappings. Incomplete/invalid replacement preserves a complete draft, explicit reset enables counterpart staging, and selection/result epochs prevent stale bindings. No hidden duplicate Office viewer may own a review ref. See [shared recovery admission](RECOVERY_UPLOAD.md).
- «Выбрать другой файл» in Word and Excel review clears the masking session, including its preview, decisions and keys. It returns to the upload screen with both document formats and the mode switcher available.
- Word and Excel share the step 3 controls for file, key and ZIP downloads, printing, and preparing a mail draft. The mail action downloads the masked document for manual attachment. On the final Excel tab, the browser prints visible sheets, rows and columns as paginated tables from the generated XLSX, including cells beyond the review preview. Formula cells use any saved results present in that workbook.
- The card with the Excel filename and step controls shares its outer edges with the content on every step. The preview and action cards sit in aligned columns on desktop and stack at the same width on narrow screens.
- The Silurus Excel viewer stays mounted while it loads the workbook; sheet
  metadata and source bytes can arrive independently. Selection/navigation is
  applied only after that source finishes loading. Original bytes stay loaded
  while review status changes; exact cell geometry drives screen-only outlines
  in both views. Known cell coordinates navigate directly without workbook-wide
  text searches. Masked preview copies refresh only when replacement contents
  change, so accepting a pending proposal reuses the same file. Keys metadata
  loads only on its own tab. Both review and result steps retain outlines, while file downloads and
  printing use the clean export. The keys tab can load its data directly from
  the marked-source view. On phones the step header grows to contain its reset
  action, and the workbook panel retains visible sheet and zoom controls.
- In the marked Excel source, selecting cells exposes a catalogue picker for
  one cell or a rectangular range. Right-click opens the same picker. A single
  cell also has a selectable text panel below the canvas, whose canonical text
  comes from `openpyxl` via the backend. Selecting a substring opens the same
  entity menu as DOCX. These assignments retain worksheet/cell coordinates and
  Unicode text offsets and are revalidated for previews and downloads.
- In DOCX and XLSX review, deciding a proposal resolves every matching
  `(entity type, text)` occurrence. The accepted group remains visible in its
  stack; if pending proposals remain, the first pending proposal is selected
  and centered in the currently selected preview. Keep an explicitly selected
  result preview open after a decision; the marked-source tab centers and
  highlights the source proposal. When none remain, the workspace advances to
  the result preview.
- DOCX's initial background result respects an explicit source-tab selection.
  A manual type menu opened during preparation stays visible, explains the
  wait, and enables its choices after preparation finishes; it never drops a
  chosen entity because of an in-flight preview.
- The upload screen has no timed mode banner. The persistent «Инструкция» entry explains the workflow without shifting the editor layout. Monetary cards omit raw Excel format codes/IDs/locales while retaining values, currency, detection reasons and scale warnings.

  - *Masking mode.* Left pane holds either the input `TextArea` or (when a `.docx` is selected) a live `DocxViewer` render, with a full-width `ButtonGroup` («Выбрать файл» — tertiary — / «Замаскировать») underneath. A `.txt` file is read client-side and its contents become the input text (it is *not* shown as a file); a `.docx` dropped or picked opens the document preview. The right pane's label row has two `Tabs` («Результат маскировки» / «Ключи демаскировки») plus the stats trigger on the right; the tabs are sized to their content so the stats stay on the same row. The result tab shows the masked `TextArea` (text) or `DocxViewer` (file); the keys tab shows the demasking YAML read-only. Both tabs and the `ButtonGroup` under the pane («Скачать замаскированный файл» / «Скачать ключи восстановления (.yaml)») are **always visible**, disabled until the artifact exists. Masking nothing shows `Маскировка не выполнена: в тексте не нашлось чувствительной информации.` — removing the input (clearing the text or the file) resets the result, so the notice goes away too.
  - *Demasking mode.* The left pane gets its own two tabs — «Данные для демаскировки» (the same text/`.docx` input) and «Ключи демаскировки» (a YAML `TextArea`, pasted or loaded as a `.yaml` file). Both modes render **separate components** (`MaskInputPane` / `DemaskInputPane`), so no input element, preview or text area is shared between them. Three buttons are always present — «Выбрать документ», «Выбрать ключи YAML» and «Восстановить данные» — enabled by completeness: picking a data file switches to the data tab, picking a keys file switches to the keys tab, and «Восстановить данные» needs both the data and valid keys. The keys are validated **on the client on every edit** (`validateKeysYaml`): while non-empty and malformed the `TextArea` gets `aria-invalid`/`[data-invalid="true"]`, an inline reason shows under it, and the request is never sent. A stats tooltip (mirroring masking) sits next to the tabs. The right pane (`UnmaskResultPane`) mirrors masking: a `.docx` was demasked → a `DocxViewer` preview; text → a read-only `TextArea`; plus a «Скачать файл» button (always present, disabled until there is something to save).

  - Stats: the shared `shared/mask-stats.ts` builds a `MaskStats{total, byLabel, uniqueByLabel, unused}` and renders both the short result-label (`totalText` → `N фрагментов`) and the `Tooltip` body (`statsBreakdown`). On **demasking** the same shape is used, plus a trailing `Не применено N:` block. Text mode derives it live from the input; **file mode reads it from the validated `manifest.json`** (`statsFromManifest` — never from headers or by parsing key placeholders). When the total is `0` there is no trigger and no tooltip.
- `shared/hooks/use-synced-scroll.ts` — `useSyncedScroll` pairs the input/result surfaces (both text areas in text mode, both DOCX surfaces in file mode) and mirrors their **relative** scroll position (`relativeScrollTop` maps `scrollTop / scrollableRange`, since masked output is shorter). The two `DocxViewer`s are paired via their `surfaceRef`.
- `shared/ui/docx-viewer.tsx` — client component that renders a `.docx` Blob into a scrollable pane via `docx-preview`'s `renderAsync`. Used for the selected source file, the masked result **and** the restored (demasked) result; accepts an optional `surfaceRef` so the parent can sync its scroll. Its optional `highlight` prop lists substrings to wrap in a `<mark class="docx-marker">` (yellow) — **preview-only**: the masked preview highlights the `[LABEL_N]` placeholders (`placeholdersFromKeys`), the demasked preview highlights the restored values (`valuesFromKeys`), and the downloaded document is never altered. Review previews also recognize generated placeholders directly from the rendered document, so highlighting does not depend on parsing keys YAML. Matches span adjacent DOCX runs inside a paragraph, so formatting splits do not hide a placeholder. The selected proposal's corresponding result placeholder is outlined and centered. The document is rendered **once per blob**; a change to `highlight` re-applies the marks in place (undoing the previous pass first) without re-parsing the document, so editing keys does not re-render the preview.
- `features/masking/corrections.ts` — client-only manual correction in text mode.
  `deriveEntities` aligns the backend result with the untouched original input
  and its keys file (the backend never sends spans); `remask` is then the single
  rewrite path: it allocates placeholders in document order with exact-value
  dedupe, rewrites the original back-to-front, emits a keys YAML with the
  `Профиль: russian-default` marker and generated Russian titles, and rebuilds
  the stats. `withLabel` / `moveEntity` / `addEntity` / `withoutEntity` reject
  overlapping spans, so keys always validate on both sides. The result pane
  keeps its read-only `TextArea` and adds a chip toolbar; a transparent hotspot
  copy over it shows the original value on hover and opens `EntityContextMenu`
  on left click with three actions — confirm the selected fragment, unmask,
  and «Изменить…». `RangeEditor` moves the fragment boundaries by whole words
  or merges them with a selection in the original, always keeping the value a
  contiguous substring of the original text. The original pane mirrors the
  current spans with a highlighted copy behind a transparent, scroll-synced
  textarea. File results are read-only: the source DOCX preview
  highlights the original key values, but a downloaded `.docx` is never
  rewritten without the backend.
- `shared/ui/theme-switcher.tsx` — `ThemeSwitcher`, the header theme control: icon-only HeroUI `Tabs` (no panels) with `Computer`/`SunLight`/`HalfMoon` from `iconoir-react`; each tab shows its name in a HeroUI `Tooltip` on hover. Drives `next-themes` (controlled `selectedKey`), so the preference persists in `localStorage` and survives a reload. The first visit defaults to light; users can choose system or dark. `app/providers.tsx` mounts the `ThemeProvider` (`attribute="class"`, `defaultTheme="light"`, `enableSystem`).
- `shared/ui/support-button.tsx` — `SupportButton`, «Связаться с разработчиком» in the header's right slot (mirrors ReportCollector): an icon-only HeroUI `Link` (`mailto:`) that expands its label on hover/focus. `SUPPORT_MAIL` is read server-side in `app/page.tsx` and passed as a prop (never a `NEXT_PUBLIC_` value); an empty value hides the control. `supportMailto()` is unit-tested.
- `app/api/mask/route.ts` — server route that validates JSON and calls `proxyMaskRequest`.
- `app/api/mask-file/route.ts` — server route that replays the multipart upload to the back and streams back the flat ZIP plus `Content-Disposition` / `Cache-Control: no-store` (no semantic X-* headers).
- `app/api/labels/route.ts` — proxies the canonical label catalogue.
- `app/api/unmask/route.ts` — server route that validates `{text, keys}` and calls `proxyUnmaskRequest`.
- `app/api/unmask-file/route.ts` — server route that replays the masked file + `keys` form field to the back and streams back the restore ZIP (restored `.docx` + `manifest.json`) with `Cache-Control: no-store`.
- `shared/api/mask.ts` — `proxyMaskRequest` / `proxyUnmaskRequest`: forward to `BACKEND_INTERNAL_URL`, pass the body/status back verbatim.
- `shared/api/mask-archive.ts` — `unpackMaskArchive`: unpacks the `/api/mask-file` ZIP (via `jszip`) into the masked document and the keys file, with the names taken from the archive entries. The two halves are then offered as separate downloads.
- `shared/config.ts` — `getBackendInternalUrl()` (throws if unset).
- `src/instrumentation.ts` — Node-runtime hook that installs a bounded global
  undici dispatcher (`headersTimeout: 60_000` / `bodyTimeout: 600_000`), so a
  large synchronous DOCX round-trip is generous-but-finite; `connectTimeout`
  keeps its default so a dead backend still fails fast. `shared/api/proxy.ts`
  streams backend responses through `new Response(response.body)` (no
  `arrayBuffer` copy) with the canonical per-route map in `front/src/shared/api/timeouts.ts
  (15 s JSON/job, 120 s upload, 300 s result). The old `0`/`0` unbounded dispatcher and
  `maxDuration = 3600` were removed in stage 4 (F-08) — long work goes through
  the durable job API, never a held-open connection.

The masked file is named `<original> (замаскированный).docx` and the keys `<original> (ключи демаскировки).yaml` (inside the ZIP; the front takes the names from the archive entries).

The header keeps the existing `ruschem_icon.png` РОСХИМА logo unchanged, with a
small illustrated red-dog mascot beside the product name «Маскировщик документов
Каштанка». The browser title follows the selected mode as «Каштанка / Маскировка»
or «Каштанка / Демаскировка».

## Deployment (prod)

`just prod` builds the prod-profile images and starts `dm-back` + `dm-worker` +
`dm-front` (the worker is mandatory — large jobs need the shared `jobs-data`
volume). The front publishes `FRONT_PORT`, the back publishes `BACKEND_PORT` to
loopback only (`127.0.0.1`). The backend has no model download or persistent
warm-up volume; API and worker startup construct their thread-local detectors
in memory. The base image is Alpine
(`python:3.15-alpine`), matching the project convention, because dropping
PyTorch removed the glibc/musl constraint.

## CI stack (`infra/compose.ci.yaml`)

`infra/compose.ci.yaml` is the isolated stack the `production` CI job boots to run the Playwright smoke tests against the real prod images (`dm-back:ci`, `dm-front:ci`). It never loads the developer's `.env`, volumes or log dirs and uses non-conflicting host ports: front **15001**, back **18001**. The backend answers `/health` immediately, so the stack wait timeout is short. Details and the job table — `docs/WORKFLOW.md`.

## Testing

- **Back** (`back/tests/`): pytest with `filterwarnings=error` and ≥80% branch coverage. The pipeline is deterministic, so tests assert exact output — no stubs and no network. Files: `test_rule_based.py`, `test_config.py`, `test_labels_api.py`, `test_mask.py`, `test_mapping.py`, `test_keys_v2.py`, `test_docx.py`, `test_ooxml.py` (synthetic OPC fixtures, §6.6), `test_unmask.py`, `test_mask_file.py` (multipart + manifest), `test_cache.py`, `test_jobs_*.py`, `test_executor.py`.
- **Front** (`front/src/**/__tests__/`): `bun test` with happy-dom (`front/src/test-setup.ts`). Covers the server-side proxy contract (`shared/api/mask.ts`) and config resolution (`shared/config.ts`).
- **e2e** (`front/e2e/`): Playwright `smoke` project against a running stack (`/api/health`, page render, text-mask round-trip). Setup — `docs/WORKFLOW.md`.

### DOCX human review

DOCX review is an in-memory three-step flow alongside legacy masking: the backend
returns detector proposals keyed to OPC part/container/text-node positions,
then accepts decisions against the same source upload and produces the existing
mask archive. After detector proposals load, the browser prepares a preview
with pending proposals provisionally masked, so the result view is available
before decisions are complete. Pending proposals must be resolved before
download; rejected spans remain original. A three-tab preview switch shows
the annotated source, generated DOCX, or YAML demasking keys. The key tab warns
that its values can restore the originals and offers a separate download.
Accepted proposals collapse into one
expandable stack at the top of the list. The selected pending proposal (or the
first pending proposal) remains expanded directly below it with its actions
visible; other unresolved and rejected cards follow. Card headers grow with the
proposal text: the HeroUI `Button` used as the clickable header is overridden to
`height: auto` so a paragraph-long fragment is not clipped by the card's
`overflow: hidden`; the sidebar scrolls instead.
Editing a decision invalidates the preview and automatically regenerates it
when the result preview is selected, keeping that preview mode active. The
result must be current before download. Operators can select text in the source
preview; the entity picker opens automatically at the cursor on mouse-up (a
right click opens the same menu), offers the catalogue types and «Отменить
выделение», and clears the DOM selection on either choice. The backend returns
a proposal only when the exact selected paragraph maps uniquely to an OOXML
container. The generated result preview highlights every placeholder taken from
its keys file; the marks exist only in the rendered DOM — never in the
downloaded DOCX, and print media renders them without a background. Selecting a
proposal scrolls the active source preview to its exact
highlight, or the result preview to its matching masked placeholder, which is
centered and outlined even when masking changed that paragraph's text. Preview
highlights require exact source paragraph matching. In the marked-source view, the selected span
is centered and outlined with a brief pulse (static when reduced motion is
requested). The reviewer may edit its boundaries, choose a catalogue type, and
explicitly confirm the type change; edited text never triggers automatic type
inference. A confirmed change applies to the matching exact-text/type group,
returns it to pending, and is rejected if its ranges conflict with another
proposal. Small files use the synchronous endpoints;
the separate `/api/review-search` endpoint finds case-insensitive matches
across editable OOXML text containers and returns the same exact locators.
Operators select a catalogue type, inspect the highlighted hits, then explicitly
apply all non-conflicting matches as accepted proposals. Conflicts remain for
manual boundary review. The sidebar search collapses to a loupe control when a
search completes. Its result count and apply action remain beside the compact
control in a single row; the full query/type form opens only when requested.
DOCX documents beyond configured byte or paragraph thresholds use durable
`review_docx` and `apply_review` jobs. Excel proposal detection opts into an
asynchronous `review_xlsx` job. Excel review
reports an indeterminate workbook-load phase followed by progress based on
processed worksheet rows; its `review.json` result is the same payload as the
synchronous endpoint. The
queue stores source/decision artifacts privately and returns proposals as a
`review.json` entry; the browser continues to own the editable review state.
Large DOCX checks report progress through main-document paragraphs, while
initial validation/loading remains indeterminate; the review UI transitions to
step 2 only after fetching and parsing the completed proposal result.
The light review screen
keeps the mode switch, filename and review status in the header;
its sidebar starts with an explicit proposal-analysis step, shows a collapsed
list with the selected proposal expanded for decisions, then presents a result
summary alongside the final preview. A compact segmented step switcher sits
above the Word workspace, matching Excel; Kashtanka jumps to the selected step
and leaves a fading paw trail. It remains visible on each step without
discarding proposals or decisions, and the result step stays locked until every
proposal has a decision. Step 3 opens
on the final DOCX preview and its screen-only placeholder highlights; adjacent
tabs can also show the marked source or the keys. The
file-name subtitle remains neutral so it does not contradict the currently
selected step. Status badges
show only the user's decision state (`На проверке`, `Принято`, `Отклонено`);
they do not imply detector confidence because the detector has no calibrated
confidence estimate. Review actions, cards, preview switch, type filter, labels,
and manual-selection menu use HeroUI v3 components, with app tokens supplying
their shared colors and surfaces; custom styles handle document layout and
exact text highlights. Shared light/dark tokens use cool neutral surfaces,
high-contrast labels, visible field borders, a standard blue action accent and
restrained green/amber/red decision colors. The palette follows neutral slate
surfaces in light and dark modes. A shared radius scale keeps controls, cards,
and the paired document/review panels visually aligned. Below 64rem, Word
stacks its step switcher, document, and proposal list vertically; Excel stacks
the workbook preview above its proposal list. Narrow phone widths retain the
step controls and allow the document/list panels to scroll independently.
Proposals with the
same exact text and data type share accept/reject decisions across all
detected occurrences. Boundary edits are rebased to matching text in repeated
source containers, and those corrected
occurrences return to pending until that matching group is accepted.
Step 3 groups DOCX, YAML, ZIP, print and email-draft actions. «Печать» is
available while the generated DOCX tab is selected and prints that preview
with the application chrome and proposal sidebar hidden. «Подготовить письмо»
downloads the masked DOCX and opens a prefilled `mailto:` draft. The user
attaches the downloaded file manually because web mailto links cannot attach
local files.

Protection profile cards display usage annotations on hover and keyboard focus, with the entire portrait frame enlarged twofold in layout, reserving space for readable annotations. The login panel is wider; narrow screens place enlarged portraits above the text. Reduced motion removes the transition. These annotations do not change processing policy.

Welcome auto-display is a browser-local preference keyed by the authenticated opaque preference scope. The welcome footer disables it; the history tab restores it with «Показывать при загрузке». Manual opening remains available. Storage failures fall back to showing the guide.

The security guide visually separates the original Roskhim asset into a rotating emblem and stationary wordmark. Reduced motion disables the animation.

The security backlog reuses the overview logo to the left of its heading, with the same responsive layout and reduced-motion behavior.

The classic login card and capabilities header use the same eight-second
animation. Kashtanka walks across clean documents and leaves muddy paw prints
that remain after she exits. The loop resets to clean pages. Browsers with
reduced motion use the original portrait.
