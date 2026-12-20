# front/ — frontend agent guide (level 2)

Root `AGENTS.md` is the entry point. Durable contracts: `docs/API.md`,
`docs/ARCHITECTURE.md`, `docs/TESTING.md`, `docs/DOCX_SUPPORT.md`; deployment —
`infra/AGENTS.md`; backend — `back/AGENTS.md`. Generated API files:
`src/shared/api/generated/openapi.d.ts` (HTTP DTOs from the live `app.openapi()`,
`bun run --cwd front gen:openapi`, compile-time only) and `labels.generated.ts`
(from `back/config/masking/labels.yaml`, `bun run --cwd front gen:labels`).
Never edit either by hand; CI checks both for freshness.

## Stack and commands (from `front/`)

Next 16.4.6 / React 19.3.1 / HeroUI **3.2.8 (v3 only)** / Tailwind 4, Bun ≥1.4.3
for `bun check` (CI and the build image pin 1.4.5), Node 26 in the production
container. **Exact versions are in `bun.lock`**, not in `package.json` ranges.

| What                         | Command                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| Install / dev / prod build   | `bun install` · `bun run dev` · `bun run build`                                         |
| Lint / check                 | `bun run lint` · `bun run lint:check`                                                   |
| Format / check               | `bun run format` · `bun run format:check`                                               |
| Typecheck                    | `bun run typecheck` (`bun check`)                                                       |
| Unit tests                   | `bun run test` (`bunfig.toml` + `src/test-setup.ts`, happy-dom)                         |
| Coverage gate                | `bun test --coverage --coverage-reporter=lcov` then `bun scripts/check-coverage.mjs 65` |
| e2e (running stack required) | `bun run test:e2e --project=smoke` with `E2E_BASE_URL`                                  |

`bun run format` can rewrite line breaks in untouched files — check `git status`
and `git diff` afterwards. The current unit inventory and the Playwright `smoke`
discovery guard live in `docs/TESTING.md` §1. The `smoke`
project currently lists 80 tests in thirteen spec files including `health`, `auth` (8 —
Keycloak login/return, session and origin checks, two-user job isolation,
profile-only theme and logout controls), `smoke` (16 —
page/mode/layout and text mask+unmask), `smoke-file` (4 — DOCX masking,
placeholders, unused keys, review revisions), `smoke-job` (3 — job submission,
cancel, result manifest), `smoke-intake` (4), `smoke-review` (3), `smoke-profiles` (4),
`smoke-office` (5 — isolation and Office recovery), `smoke-pdf` (1 — mocked PDF review, draft and export), `smoke-a11y` (20 — support motion/focus, axe scans,
keyboard), `rerender-smoke` and `hover-smoke`; it needs a prepared stack and
probe files are excluded. CI pipes `playwright test --project=smoke --list`
into `bun e2e/check-smoke-discovery.mjs`, which requires all thirteen exact
basenames, ≥8 in the auth spec, ≥16 in the main spec, ≥4 in the file spec,
≥3 jobs, ≥4 intake, ≥3 review, ≥4 masking profiles, ≥5 Office, ≥1 PDF, ≥20 a11y and ≥80 overall — the per-spec floors keep the split's
coverage individually guarded. `playwright.config.ts` `testMatch` covers every
`smoke-*` name. The listing needs no running stack:

```sh
bunx --no-install playwright test --project=smoke --list > smoke-tests.txt
bun e2e/check-smoke-discovery.mjs smoke-tests.txt
```

`local.playwright.config.ts` is the local-only Chrome-on-PATH helper; it
derives discovery from the committed config and overrides only the launcher
and reporter. Shared E2E helpers: `e2e/_helpers.ts` (data/keys textarea names,
both DOCX fixtures, `switchMode()`), `e2e/helpers/selectors.ts` (hidden file
input), `e2e/helpers/timing.ts` (two-frame gesture grace, close-grace helper)
and `e2e/helpers/a11y.ts` (explicit WCAG 2/2.1 A/AA axe scan + settled-UI
wait); `focusByKeyboard` is local to `smoke-a11y.spec.ts`.
Unit timing tests use `jest.useFakeTimers()` from `bun:test` with `useRealTimers()`
in `finally`/`afterEach`.

## HeroUI v3 — mandatory reference

Index: <https://heroui.com/react/llms.txt>; full text: `llms-full.txt` (~5.8 MB —
fetch one page from the index or `rg` a local copy, **never load it whole**);
theme guide: `DESIGN.md`. The `heroui-react` MCP serves the same docs. Site docs
may be newer than 3.2.8 — verify the installed version and its TypeScript
declarations before using an unfamiliar API. Never copy `llms-full.txt` into the
repo. Verified gotchas:

- `Button`: `variant="primary"` / `isDisabled` — no `color` or `isLoading`.
- `TextArea` (exact spelling) is the bare react-aria primitive: `value` /
  `onChange`, `disabled`, `readOnly`; no `label`, `onValueChange`, `isDisabled`,
  `minRows`.
- `Tabs` needs `Tabs.ListContainer` (pill) **and** `<Tabs.Indicator />` in every
  `Tabs.Tab` (moving highlight); a `Tabs.Tab` is a `<button>` — never nest a
  button, wrap icons in `Tooltip.Trigger` (invariant 10 makes that wrapper
  presentational). Keep theme selection and confirmed logout inside the profile
  dialog only. Its `ThemeSwitcher` uses a `ToggleButtonGroup`. Reserve
  `data-theme` for theme roots and mark each option with `data-preference`.
  Save through `PATCH /api/auth/profile` to PostgreSQL `users.theme`. The signed
  session carries the saved value and `next-themes` mirrors it in localStorage.

## Strict TypeScript options

`tsconfig.json` keeps `strict` and adds `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `noImplicitReturns` and
`noFallthroughCasesInSwitch` (evidence and the rejected
`noPropertyAccessFromIndexSignature`: root `TODO.md` §"Frontend strict
TypeScript indexing"). Durable coding rules:

- Indexed access and regex captures are `T | undefined` — guard explicitly
  (`capture()` in `globals-conventions.test.ts`, capture locals in
  `keys-parse.ts`); no `!`, blanket `as` or `?? 0` to silence diagnostics.
- HeroUI 3.2.8 optional props exclude `undefined`: omit the prop when absent
  (conditional spread); `disabledProps()` omits `className` when enabled.
  Passing `undefined` explicitly is a type error by design.
- `RequestInit.signal` accepts `AbortSignal | null` only: use `signal ?? null`
  for an optional caller signal.
- Generated API declarations compile unchanged under all four options; never
  hand-edit them.

## Critical invariants

1. Two modes («Маскировка» / «Демаскировка») switch through a hover dropdown in
   the brand (`brand.tsx` + `hover-dropdown.tsx`, `menuitemradio`), **not** Tabs.
   State is `Record<AppMode, ModeState>` + `update(patch)` in
   `features/masking/use-masker-workflow.ts` — switching keeps both drafts.
   `document.title` is per mode; there is deliberately **no `metadata.title`**
   (Next 16/React 19 would overwrite the client-set title after hydration).
   Last mode lives in `localStorage["docmasker.mode"]`; restoring it and writing
   the title share one `useEffect([mode])`. Titles are exactly
   `ДокМаскер / Маскировка` and `ДокМаскер / Демаскировка`.
2. `docx-preview` is client-only (`"use client"` + `useEffect`); never call
   `renderAsync` server-side. Highlights are applied to rendered DOM **after**
   render, preview-only, idempotent, and guarded by `generationRef` against a
   stale file switch. Each generation renders into its own **detached** staging
   host; only the current generation moves sanitized nodes into the
   script-free sandboxed preview frame. A stale `renderAsync` can never
   overwrite a newer Blob. The frame CSP blocks external requests and scripts;
   `renderAltChunks` stays disabled. Obsolete hosts are cleared on
   switch/unmount/success/failure.
   Downloaded documents are never altered. Preview needles are literal and
   **longest-match-first at the earliest position** (keys order never decides
   an overlap); matching may span neighbouring text nodes of one paragraph but
   never crosses paragraphs. Every pass removes previous marks first.
   When reconstructing text offsets, `corrections.ts::deriveEntities` must
   consume the original contiguously. A later matching substring cannot
   justify silently skipping an unmatched span.
3. The two panes scroll by **ratio** (`useSyncedScroll`), not pixels. Narrow
   screens (`<64rem`) stack them; only `.editor-pane__label--mask-input` drops
   its desktop `min-height`. Keep `overflow-y: auto` but hide the scrollbar;
   the page itself must not scroll.
4. `.txt` is input text, read client-side and never posted to `/api/mask-file`.
   DOCX, XLSX and XLSM use the owner-scoped Office review; RTF is offered only
   while its isolated converter reports ready. Route the picker and drag events
   through `document-formats.ts` and `use-file-input.ts`. ZIP intake submits
   supported files as individual Office reviews, with the selected categories
   applied to each. PDF masking and OCR export go through `features/pdf` and
   the owner-scoped PDF API; only the editable DOCX/XLSX export may be handed
   to Office review. Require page confirmation and warn that OCR and the
   recognized download can contain unmasked sensitive data.
   `features/protection` keeps the protection profile separate from category
   presets, prompts for passwords locally, encrypts keys before download and
   enforces the stronger of current and saved document requirements. Never
   send passwords or store documents/keys in browser storage. Numbered pair
   recovery is all-or-nothing; document-only and originals-only ZIPs remain
   separate, without automatic encryption. Ask before each strict one-shot
   operation, including the final Office confirmation.
   Read a recovery document and YAML atomically, in either order. Invalidate
   outstanding reads on new input. Uploaded TXT opens in-page review and
   requires confirmation before either download. Pasted input can skip review.
   Keep the original and pending decisions in memory, and replace text, stats
   and keys together only after a one-pass recovery check. The result label `N фрагментов` counts
   distinct values (`uniqueTotal`); `manifest.json` (with `unused_keys`) is the
   single source of UI stats — never headers or placeholder counting. External
   manifest bytes are parsed as `unknown` and fully validated at runtime by
   `shared/api/manifest-validation.ts` (`parseResultManifest`,
   `ManifestValidationError` with a fixed Russian detail). Generated OpenAPI
   DTOs are compile-time only and do not cover this ZIP-internal file — never
   replace the guard with a `as ResultManifest` cast or `?? 0` defaults. Only
   `complete === true` with empty `coverage.unprocessed_text_parts` and
   `coverage.rejected_parts` is accepted; unknown extra fields stay tolerated.
   Tooltip body: `shared/mask-stats.ts::statsBreakdown` (`unique (total с повторами)`
   per label, plus `Не применено N:` on demasking when `N != 0`). DOCX
   occurrence counts come from `placeholder-count.ts::countPlaceholdersInDocx`:
   a pre-operation scan of the **uploaded masked file** (the demasking input),
   single-flight per Blob and bounded by `PLACEHOLDER_SCAN_LIMITS`. The headline
   stays the distinct-key count from the parsed keys; the scan only supplies
   total occurrences. The backend has no equivalent unmask aggregate (it records
   placeholder presence only), so this scan is not a result statistic — see
   `docs/DOCX_SUPPORT.md` §"Demasking input placeholder count". The scan uses
   `shared/api/bounded-zip-scan.ts` with native
   `DecompressionStream("deflate-raw")`, **not** JSZip: `blob.size` is checked
   against 25 MiB (`maxSourceBytes`, the backend `UPLOAD_MAX_MB` default) before
   `arrayBuffer()`; entry count and declared XML sizes are preflighted but are
   untrusted; actual decompressed bytes are counted during inflate and stop the
   scan at 64 MiB, with UTF-8 stream decoding and a 512-char marker carry. JSZip
   3.10.2 remains only for result-archive unpacking (invariant 8). Backend
   validation stays authoritative; stale results are rejected by the existing
   `active` flag, not by a second generation mechanism.
5. Keys are validated on both sides: `validateKeysYaml` in
   `shared/api/mask.ts` runs on **every keystroke**; the backend authority is
   `back/src/masking/mapping.py::validate_keys_yaml` (422 with Russian `detail`).
   The editor gets `aria-invalid` and a red message; request is not sent. Keys
   file is `.yaml` (read also `.yml`), with the `Профиль` marker. Never edit
   `labels.generated.ts` by hand; regenerate with
   `bun run --cwd front gen:labels` when the backend catalogue changes.
   Placeholder parsing splits the index at the **last underscore** and accepts
   only IDs in the generated catalogue; this is required for compound IDs such
   as `[PASSPORT_RU_1]` and `[BANK_DETAILS_1]`. Unknown marker-like strings stay
   literal in counts, highlighting and correction previews.
6. Every proxied `/api/*` response keeps the backend's `Cache-Control: no-store`
   and `Pragma: no-cache` (`proxy.ts::passThrough`,
   `mask-proxy.ts::passJsonHeaders`) — PII JSON and ZIPs must never be cached. The
   typed `queue_full` 429 also forwards `Retry-After` verbatim (jobs, file and
   JSON proxies); no client auto-retry is added.
7. Route timeouts are canonical in `shared/api/timeouts.ts` (15 s JSON/job,
   120 s upload, 300 s result, 20 min client job-wait).
   `proxy.ts::postToBackend` combines `AbortSignal.timeout` with the incoming
   abort signal, forwards `X-Request-ID`, and streams multipart unchanged
   (`duplex: "half"`, never `formData()`). Long work goes through `/api/jobs`
   (`app/api/jobs/route.ts` handles submission and `[...path]/route.ts` handles
   status, download and cancellation). `waitForJob` polls `status_url` with
   backoff under `JOB_WAIT_TIMEOUT_MS`, unpacks the flat result ZIP, and
   `endJob()` clears the id on a terminal state or dismissal.
8. Job cancel/resume stores the opaque job handle, mode and optional TXT review flag in
   `sessionStorage["docmasker.activeJob"]`; `DELETE /api/jobs/{id}` cancels the
   server job. Each mode owns an `AbortController` for local polling, including
   after reload. Only resume a handle with same-origin relative URLs matching
   its UUID. Display the server phase and percentage only for the matching
   job. Switching modes retains in-memory review decisions. `cancelJob()` returns
   `accepted` / `already_terminal` / `failed` and never treats a non-2xx or
   network error as confirmed; the UI only clears active state on accepted or
   terminal, and leaves polling running when cancellation could not be
   confirmed. `waitForJob()` removes each abort listener when its poll timer
   fires and clears the timer on abort. A result ZIP without `result.json`
   clears cleanly; the browser retains the full result Blob while JSZip
   unpacks it (documented client-side memory limit, not streaming). Result
   unpacking checks the abort signal at every await boundary: a confirmed
   cancellation or unmount discards partial entries and publishes no result;
   `useJobLifecycle` aborts its local controller on unmount without cancelling
   the server job. JSZip 3.10.2 stays — measurement and rejected alternatives
   are in `docs/DOCX_SUPPORT.md` §"Result-archive unpacking".
9. Support-pill motion is restored by maintainer decision 2026-11-28 after the
   user reported the audited expansion felt "слишком быстро": `.support-link`
   animates `gap` over `--app-motion-gap: 180ms` and the label `max-width` over
   `--app-motion-expand: 220ms` (same `cubic-bezier(0.22, 1, 0.36, 1)` easing),
   with `background-color`/`opacity` at `--app-motion-fast: 140ms`. Do not
   reintroduce the snap or the `translateX` reveal — the measured layout cost is
   explicitly accepted. Reduced motion still zeroes all three tokens to `0ms`;
   the compact Tooltip and hover/focus/keyboard end states stay intact. Current
   values and decision record: `docs/FRONTEND-AUDIT.md` §"Current frontend
   contracts" and `docs/ARCHITECTURE.md`.
10. Accessibility scans use `@axe-core/playwright` **dev-only** with the explicit
    tags `wcag2a`/`wcag2aa`/`wcag21a`/`wcag21aa` (no rule disabling), run from
    `smoke-a11y.spec.ts` via `e2e/helpers/a11y.ts` after animations settle. React
    Aria tabs always render a real `Tabs.Panel` with a **static** id — the
    collection caches the panel id at first render, so a dynamic key keeps its
    old id and leaves `aria-controls` dangling. The profile theme selector uses a single-selection `ToggleButtonGroup`; it is not a tabbed panel. Keep each option keyboard-operable and clearly named. Keep the explicit `:focus-visible` outline for controls whose
    HeroUI/Tailwind ring variables resolve to no visible ring. Strategy and
    findings have one canonical home in `docs/ACCESSIBILITY.md`; a green axe
    scan is not an accessibility claim. Screen-reader verification is OUT OF
    SCOPE by maintainer decision (2026-11-28); automated axe scans and manual
    keyboard/focus review are the agreed coverage. Do not claim a screen-reader
    audit.

## Layout (detail — docs/ARCHITECTURE.md)

`app/page.tsx` reads `SUPPORT_MAIL` and renders `app/masker-page.tsx` (thin view);
handlers live in `features/masking/use-masker-workflow.ts`, presentation in
`shared/ui/input-panes.tsx`, `result-panes.tsx`, `doc-preview-shell.tsx` and
`pane-types.ts`; `shared/api/mask.ts` holds client-safe helpers, while
`shared/api/mask-proxy.ts` and `shared/api/proxy.ts` hold server-only forwarding
code. Keep server auth modules out of every Client Component import graph;
`next/headers` belongs only in App Router server modules. `app/api/*` are
server-side proxies (browser only calls its own origin);
`src/instrumentation.ts` sets bounded undici timeouts. The `shared/api` test/adapter
map splits by contract: `shared/api/__tests__/mask.test.ts` pins the proxy
fetch/timeout/header contract (`proxyMaskRequest`, `proxyUnmaskRequest` from
`mask-proxy.ts`, proxy
timeouts), `shared/api/__tests__/keys-parse.test.ts` pins the pure YAML/keys
contract (`validateKeysYaml`, `parseSimpleYaml`, shared parse result,
`placeholdersFromKeys`/`valuesFromKeys`), and only genuinely duplicated setup lives
in `shared/api/__tests__/_fixtures.ts` (the backend stand URL).

## Working rules

- Static checkers run on staged files at commit and the whole tree in CI
  (shared maintainer policy 2026-11-25).
- **Docstring policy:** D100–D107 are ignored in `back/pyproject.toml`; write a
  docstring only for a non-obvious contract, never to satisfy a linter.
- Update the matching `docs/` file in the same change; no debug artifacts; no
  PII in logs, metrics, errors or cache keys.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Masking profiles

- The workspace summary and editor in `features/masking-profiles/` select
  categories for text, TXT and DOCX. Keep the editor draft separate from the
  last applied choice. Back and Escape preserve the original result. Rerunning
  uses the original input and replaces the previous review.
- Load presets and the account-specific storage scope from the signed
  catalogue route. Only local templates and the last preset ID belong in
  that scope. Never send names, descriptions or document values to the
  snapshot endpoint. Switching between text and Word requires validation
  for the new format, even when category IDs are unchanged.
- Pass the full snapshot to mask requests. Resume from the authenticated
  result, never from mutable browser preferences. Category presets do not
  control the security tier, account settings or demasking.

## Personal queue

- `features/queue/` displays the authenticated owner's paginated Office
  sessions and generic jobs. Reopening an Office session selects masking mode
  and preserves other sessions; starting another review must not delete them.
  The queue exposes only the server's status and progress and uses the
  authorized result, cancellation and deletion endpoints. Bulk cleanup reports
  its pending background work instead of claiming files are already gone.
- The queue's documents-only ZIP fetches each confirmed result through its
  owner-checked endpoint, caps the file count and total bytes, and must not
  include keys, originals or a partial archive after an error or cancellation.
- `features/office/print-result.ts` fetches the current confirmed artifact and
  prints inside a script-free sandbox with network requests blocked. Excel
  printing reconstructs visible saved values as text; it never evaluates
  formulas or renders the original workbook or recovery keys.

## Authentication

`app/page.tsx` verifies the signed session and redirects unauthenticated
visitors to `/api/auth/login`. `shared/auth/` owns the HMAC session and signed
identity headers. Routes under `app/api/auth/` own OIDC and profile updates. Never store
tokens, claims, inputs, keys or passwords in browser storage or logs. API route
handlers require a canonical unpadded base64url signature on `dm_session`.
Compare the encoded HMAC in constant time to reject alternate byte-equivalent
representations. Without a verified session the request fails closed; the central backend proxy signs the
identity after validating the browser's original `Origin` against
`AUTH_APP_ORIGIN` on writes. E2E auth tests use the real
local Keycloak flow, not a password bypass. See `docs/KEYCLOAK.md`.
