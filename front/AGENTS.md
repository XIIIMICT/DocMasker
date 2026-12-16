# front/ — frontend agent guide

This file owns the frontend landmines: exact stack versions, commands, the
HeroUI rules every agent must follow when touching UI code, and the state/UI
invariants. It is a level-2 guide: contracts live in `docs/API.md`, testing in
`docs/TESTING.md`, architecture in `docs/ARCHITECTURE.md`. Deployment facts live
in `infra/AGENTS.md`, backend facts in `back/AGENTS.md` and its nested guides.
OpenAPI→TS client generation is **deferred** (`TODO.md`); `labels.generated.ts`
is generated from the backend catalogue and is the only generated API file.

## Stack (exact installed versions, resolved from `bun.lock`)

Manifest ranges in `package.json` are not the installed versions — always read
`bun.lock` when you need the precise number. As of 2026-11-23:

| Package                            | Manifest              | Installed       |
| ---------------------------------- | --------------------- | --------------- |
| next                               | `16.4.6` (pinned)     | 16.4.6          |
| react / react-dom                  | `19.3.1` (pinned)     | 19.3.1          |
| @heroui/react                      | `^3.2.8`              | **3.2.8**       |
| @heroui/styles                     | `^3.2.8`              | 3.2.8           |
| @silurus/ooxml                     | `0.91.1`              | 0.91.1          |
| docx-preview                       | `^0.4.1`              | 0.4.1           |
| jszip                              | `^3.10.2`             | 3.10.2          |
| undici                             | `^8.13.1`             | 8.13.1          |
| next-themes                        | `^0.4.6`              | 0.4.6           |
| iconoir-react                      | `^7.12.2`             | 7.12.2          |
| tailwindcss / @tailwindcss/postcss | `^4.3.5`              | 4.3.5           |
| typescript                         | `^7.0.2`              | 7.0.2           |
| oxlint / oxfmt                     | `^1.94.0` / `^0.79.0` | 1.94.0 / 0.79.0 |
| @playwright/test                   | `^1.65.1`             | 1.65.1          |
| happy-dom                          | `^21.0.4`             | 21.0.4          |

Runtime: Bun ≥ 1.4 (dev/typecheck — `bun check` needs ≥ 1.4.3); production
container runs **Node 26** (`node:26-alpine`). HeroUI is **v3** — never mix in
v2 APIs or examples.

The Next auth proxy buffers upload bodies before BFF forwarding. Preserve the
explicit envelope in `next.config.ts`; limits and the public-origin regression
are documented in `docs/OPERATIONS.md`, "PDF upload envelope".
Numbered Office recovery packages use the shared upload and password protection
flow described in `docs/RECOVERY_UPLOAD.md`.
Keep ZIP encryption, YAML-only protection and unlocking in the shared password
dialog. Use the still shield for reduced motion and for unlocking.

## HeroUI — mandatory reference

Official full-text React reference: **<https://heroui.com/react/llms-full.txt>**

Rules:

1. Whenever a task touches HeroUI components — props, slots, composition,
   variants, styling, forms, overlays, accessibility — consult that reference
   for the specific component before writing code. Do not guess props from
   memory and do not reuse search-result examples blindly.
2. The site's current docs may describe an API newer than the installed
   package. Check the exact `@heroui/react` version in `front/bun.lock` first
   and only use APIs that version supports; when in doubt, verify against the
   package's own TypeScript declarations in `node_modules/@heroui/react`.
3. Never copy `llms-full.txt` (or any part of it) into the repository.
4. After changing HeroUI components, run the checks below (typecheck, lint,
   unit tests, and the relevant Playwright scenarios when UI behavior changed).

### HeroUI v3 facts (verified against 3.2.8)

- **Slot-based compound components, not v2.** `Button` has no `color` or
  `isLoading` — use `variant="primary"` and `isDisabled`.
- **`TextArea`** (exact spelling) is the bare react-aria primitive: `value` /
  `onChange`, `disabled`, `readOnly`. No `label`, `onValueChange`, `isDisabled`,
  `minRows` — those v2-style props do not exist and surface as TS errors.
- **`Tabs` needs composition** to look right: the pill background lives on
  `Tabs.ListContainer` (`.tabs__list-container`, `bg-default`) and the moving
  highlight on a `<Tabs.Indicator />` rendered inside every `Tabs.Tab` — omit
  either and the tabs render as bare text. `Tabs.Tab` renders a `<button>`, so
  never nest another button inside it; wrap icons in `Tooltip.Trigger` instead.
- The theme switcher (`shared/ui/theme-switcher.tsx`) uses icon-only `Tabs`
  with **no** `Tabs.Panel` — selection drives `next-themes` as a side effect;
  names appear only in hover `Tooltip`s.

## Layout map

- `shared/ui/welcome-guide.tsx` opens the onboarding HeroUI `Modal` unless the current user has disabled
  automatic display in local storage using the server-issued opaque preference scope.
  The welcome footer and history tab can change this preference. Closing alone is local state. The
  header trigger reopens it at every document step; mode/format changes must
  not remount it. Keep illustrations decorative SVG, text selectable, theme
  tokens and standard HeroUI surfaces. Mobile content scrolls inside the modal.
  See `docs/USER_GUIDE.ru.md` and `docs/USER_GUIDE.en.md`.

- `app/page.tsx` — thin server component: reads `SUPPORT_MAIL` and renders the
  client `MaskerPage` (`app/masker-page.tsx`). The single page has two top-level
  modes («Маскировка» / «Демаскировка»). Mode state is `Record<AppMode, ModeState>` with an
  `update(patch)` helper: **switching modes keeps both drafts** — never
  reintroduce a reset-on-switch. The mode switcher is a hover dropdown inside
  the brand (`shared/ui/brand.tsx` + `shared/ui/hover-dropdown.tsx`,
  `menuitemradio` items), not `Tabs`.
- `proxy.ts` is the authentication gate for every page and BFF API route.
  Telegram OIDC handlers live under `app/auth/telegram/`; keep state, nonce and
  PKCE verification server-side in `shared/auth/telegram.ts`. The login cookie
  is HttpOnly and must never be read by client code. `/api/health`, OIDC
  start/callback, logout and the bot webhook are public; the webhook must verify
  Telegram's secret-token header and admin numeric ID. First logins remain
  pending until admin approval; do not exempt document or job routes from the
  gate.
  `AUTH_ACCESS_MODE=temporary` explicitly replaces Telegram with the same
  welcome artwork and a public test-entry button. The temporary POST requires
  the configured origin and issues only an anonymous HttpOnly visitor cookie.
  Keep Telegram as the default; switching modes invalidates the other provider's
  cookies. Preserve the existing Telegram code and approvals for restoration.
  The visible sign-in profile selector stores only an expiring tab-local preference.
  The workspace verifies availability before applying it and mounting upload
  controls. Preserve the standard default and the optional poster appearance
  separately from corporate and Easter palettes. Use HeroUI RadioGroup,
  ToggleButton and Popover. Keep the shared protection portraits in their original
  colors across login and workspace. Check artwork replacements in both pickers.
  See `docs/PROCESSING_PROFILES.ru.md`.
  First-login approval notifications are sent to the configured Telegram admin
  and, when SMTP is configured, the admin email. Keep SMTP secrets server-only;
  never include document content in these notifications or logs.
- `app/masker-page.tsx` — thin view (header + editor grid + hidden file inputs);
  it calls `features/masking/use-masker-workflow.ts` for all state/handlers and
  renders `shared/ui/panes.tsx`; it owns no business logic. Keep the Word/Excel
  entry in the header next to «Инструкция». Its visible label lists the Office
  extensions enabled in the shared picker, including `.xlsm` and `.rtf` where
  available. It routes through the existing `fileKind` handler. The separate PDF
  entry defaults to raster masking and opens Word/Excel OCR choices through a
  separate action. Entry changes must preserve drafts, imported profile/context and
  independent masking/demasking state. Keep primary HeroUI `Tabs` with the
  built-in indicator and decorative Iconoir icons.
- The server Office review groups navigation, refresh and retry in its header.
  Display the fixed parser reason below it and show the saved-decision count
  only when the document has saved decisions.
  Bulk accept for spreadsheets fills only pending decisions via the same
  revisioned save as individual decisions; export still requires confirmation.
  Keep Office, PDF and ZIP progress on the shared HeroUI progress control.
  Use real phases and counts, with an indeterminate bar for unknown timing.
  Keep the accepted stack and apply an individual automatic decision to all
  exact label/text occurrences in the workbook. Inline marks refer to exact
  code-point offsets within the selected cell. A boundary edit replaces the
  automatic decision with an explicit manual mask at that cell only.
- `features/masking/` — `types.ts` (ModeState, value types, constants,
  `emptyModeState`, `fileKind`), `use-masker-workflow.ts` (state, derived values,
  drag/drop, text/file/job handlers, downloads, scroll-sync refs),
  `corrections.ts` (pure client-side entity alignment / re-mask model).
  `shared/api/mask-helpers.ts` holds the pure backend/job response adapters,
  `shared/ui/panes.tsx` the four input/result panes + shared bits. Keep handlers
  in the hook and presentation in panes — a new feature adds a module here, not
  lines to `masker-page.tsx` again.
- `shared/ui/docx-viewer.tsx` — client-only `docx-preview` renderer
  (`"use client"` + `useEffect`; never call `renderAsync` on the server). The
  `highlight` prop wraps substrings in `<mark>` **after** render —
  preview-only; downloaded documents are never altered. Editing keys must not
  re-parse the document (highlights are re-applied in place).
- `shared/hooks/use-synced-scroll.ts` — pairs the two panes by scroll **ratio**
  (masked text is shorter than the original).
- `shared/api/mask.ts` — backend proxy helpers, the client-side keys validator
  (`validateKeysYaml`, runs on every keystroke) and the `Профиль` marker.
  `KEYS_SECTION_TITLES` / `KEYS_TITLE_LABELS` and the tooltip titles come from
  `shared/api/labels.generated.ts`, generated from the backend's canonical
  `back/config/masking/labels.yaml` (`bun run --cwd front gen:labels`; CI
  checks freshness). Never edit the generated file or re-introduce hardcoded
  title lists; `app/api/labels/route.ts` also proxies the runtime catalogue.
  Backend `mapping.py::validate_keys_yaml` remains authoritative.
  Metadata-only Office YAML is valid without entity sections; preserve its
  versioned recovery comment when sending keys. See `docs/CORE_METADATA.md`.
- `shared/api/mask-archive.ts` — unpacks the `/api/mask-file` ZIP (jszip) into
  the masked document and its demasking keys.
- `features/masking/xlsx-review-workspace.tsx` — Excel review gets metadata and
  proposals from `/api/preview-xlsx` and `/api/review-xlsx`; workbook parsing,
  masking, result preview copies and export stay on the backend using
  `openpyxl`. `xlsx-preview-pane.tsx` renders those workbook bytes in the
  client-only `@silurus/ooxml/xlsx` viewer. Proposal analysis opts into the
  durable `/api/review-xlsx` job path and polls safe status metadata; show an
  indeterminate HeroUI progress bar while the workbook loads, then the backend
  row-based progress while it scans. Move to step 2 only after `review.json`
  has been fetched and parsed. Keep the synchronous API fallback contract.
  Load it dynamically in an effect,
  keep its host mounted while loading, and start only after sheet metadata
  has mounted that host. Gate navigation on the loaded source so the first
  selected proposal is centered after asynchronous loading completes. Keep
  screen-only cell borders on step 3 as well; downloads and printing use the
  undecorated export. Recovery keys can be requested directly from the source
  tab without first opening the result tab. Always
  destroy it on source change/unmount, and do not implement a second interactive
  workbook reader in custom frontend code. The separate print document builder
  remains responsible only for print layout. Keep the viewer's sheet tabs and zoom controls, connect its
  sheet/cell selection to proposal navigation, and use the viewer's row/column
  or rectangular selection to choose a catalogue assignment. Right-clicking a
  selected area opens the same HeroUI catalogue. `xlsx-selection-actions.tsx`
  reads a selected cell's canonical text from the backend and allows exact word
  selection in a text panel below the canvas; the native canvas itself selects
  cells, not substrings. Keep Unicode offsets and structural coordinates in
  `assignments`; never infer text positions from canvas geometry. Pointer drags
  and keyboard navigation cancel stale programmatic centering. Original bytes
  stay loaded while decisions change. Paint status using the viewer's exact
  `getCellViewportRect` geometry, refreshed from `onViewportChange`; never call
  full-workbook `findText` to navigate to a known cell. Result copies request
  `decorate=false`; both views use local screen-only cell outlines. Cache result
  bytes by effective replacements: pending and accepted are equivalent, while
  rejection, boundaries, type and assignments invalidate them. Fetch marker/YAML
  metadata only for the keys tab, not alongside every result workbook. The three
  stages use HeroUI Tabs and keep the review draft mounted across mode changes.
  The outer step panels use zero padding to share the file and navigation
  card's edges. `xlsx-preview-pane.tsx` uses HeroUI tabs for marked source, the
  result, and keys. Send structural assignments to the backend and preserve
  decisions for unaffected IDs. A card selects and centers its cell. Show the
  supplied `detail_kind` for a known subtype such as ИНН.
  Step 2 also supports a workbook-wide text search using the same private review
  session as preview and review. Search on the backend, keep exact worksheet,
  cell and Unicode offsets, visibly mark all hit cells, and let the operator
  choose the label before adding all hits as accepted manual proposals. Do not
  search only the bounded initial preview returned by `openpyxl`.
  Identical text and type share one accept/reject decision across all sheets,
  including hidden sheets. Show the occurrence count and collapse the whole
  accepted group into the existing stack. After an individual decision, keep
  that stack visible and advance to the next pending proposal, centered in the
  currently selected preview. Do not reset a selected result preview after an
  individual decision; in the marked source, keep the proposal highlight. When
  none remain, show the result preview. Keep different text/type pairs separate.
  Step 3 shows a document-local processing summary for DOCX and XLSX: system
  findings, manual corrections/additions, decision totals and a collapsible
  label breakdown. These are workflow counts, not detector accuracy or
  confidence. Keep origin/correction flags in client state; never send them to
  the backend.
  `dictionary_match` is backend metadata for same-type private `always_mask`
  matches. Use it for an explicit chip, a distinct source highlight and a
  document-local counter on steps 2 and 3; never expose dictionary values or
  treat this flag as confidence. Global exception changes remain administrator
  configuration, not an operator review action. `ExceptionRequestAction`
  allows an operator to submit only a selected organization proposal, its label
  and a reason after explicit consent. Other labels are excluded to prevent
  personal identifiers entering the global dictionary flow. It must not include
  the source document, filename or surrounding text; the protected same-origin route sends the
  request to the admin Telegram and optional SMTP channel without app-side
  persistence. It never mutates config. Only the administrator may review and
  manually update the private YAML, validate it and restart the service.
  `xlsx-range-editor.tsx` moves the boundaries by word or Unicode code point
  inside the original cell; saving returns the proposal to pending. Invalidate
  the generated bundle when assignments, decisions or boundaries change.
  Display only current server preview markers and keep the selected view while
  they refresh. Share the accepted-proposal stack with DOCX. Keep the bulk
  action outside the scrolling list and submit the updated decisions when it
  opens step 3. Once all proposals are resolved, export the XLSX, YAML keys or
  complete ZIP from `/api/apply-xlsx-review`. Share the step 3 delivery controls
  with DOCX. Open a mail draft and download the masked XLSX for attachment.
  For printing, build the tables in an isolated frame from the exported
  workbook's visible sheets, rows and columns. The original file remains in
  browser state until export. The Word/Excel selector appears before uploads in both masking and
  demasking modes; changing format clears only the current mode's selected
  document. See `docs/API.md` for the XLSX payload and scan limits.
- `shared/api/jobs.ts` / `jobs-types.ts` — client for the durable job API:
  `waitForJob` polls status with backoff and unpacks the flat result ZIP;
  all four mask/unmask handlers accept a 202 and show the same result. Its
  optional progress callback receives status snapshots before the terminal
  result is fetched; Excel review uses this to update the HeroUI progress bar.
  `app/api/jobs/[...path]/route.ts` proxies `/api/jobs/*` to the backend.
- `shared/mask-stats.ts` — result-label text and the stats tooltip body.
- `app/api/{mask,mask-file,unmask,unmask-file,health}/route.ts` — server-side
  proxies; the browser talks only to its own origin.
- `src/instrumentation.ts` — bounded global undici dispatcher
  (`headersTimeout: 60_000` / `bodyTimeout: 600_000`, finite outer net only).
  `shared/api/timeouts.ts` is the **canonical** route→timeout map
  (15 s JSON/job, 120 s upload, 300 s result, 20 min client job-wait);
  `shared/api/proxy.ts::postToBackend` applies it via `AbortSignal.timeout`
  combined with the incoming request's abort signal (`AbortSignal.any`),
  streams responses through `new Response(response.body)` and forwards
  `X-Request-ID`. File routes forward the multipart stream unchanged
  (`duplex: "half"`) — never rebuild `FormData`.

## Frontend landmines (moved from the root cheat sheet)

1. **HeroUI v3 is Slot-based, not v2** — see the HeroUI section above. `Tabs`
   renders no pill background and no selected indicator unless composed
   (`Tabs.ListContainer` + a `<Tabs.Indicator />` per `Tabs.Tab`); `Tabs.Tab`
   renders a `<button>`, so never nest another button inside it. The in-pane
   result tabs are a separate `Tabs` from the mode switcher and still need both.
2. **`docx-preview` is a client-only renderer.** `DocxViewer`
   (`shared/ui/docx-viewer.tsx`) renders a Blob into a scrollable pane inside a
   `"use client"` component via `useEffect` — never call `renderAsync` in an
   RSC/server context. The rendered DOM is thrown away on unmount
   (`container.innerHTML = ""`). Its `highlight` prop wraps listed substrings in
   `<mark>` **after** render — preview-only (mask placeholders for a masked
   preview, restored values for a demasked one); never write a highlight into
   the document on the backend. A generation guard (`generationRef` bumped on
   every render/cleanup) prevents a stale `renderAsync()` from writing the
   previous Blob's DOM after a fast file switch or unmount; re-applying
   highlights is idempotent (no nested `<mark>`).
3. **The two panes scroll in lock-step.** `useSyncedScroll`
   (`shared/hooks/use-synced-scroll.ts`) pairs the input/result surfaces (both
   text areas, or both DOCX previews) mapping the **scroll ratio**, not pixels —
   masked text is shorter. `DocxViewer` takes a `surfaceRef` so the parent can
   observe its scrollable element. It is disabled while the result pane shows an
   error (there is no document to align with). On narrow screens (`< 64rem`)
   the panes stack in one column: `.editor-grid` uses
   `grid-auto-rows: min-content; align-content: start` so each pane grows to
   its textarea + buttons — with `1fr` rows the first pane's buttons spill over
   the next pane's tab row/label. **Only the masking input label**
   (`.editor-pane__label--mask-input`) drops its desktop `min-height: 2.5rem`
   under this breakpoint: that height existed solely to centre the label
   against the result `Tabs` on the same row, and the Tabs move below on
   mobile. The grid keeps `overflow-y: auto` for tall
   documents but hides the bar (`scrollbar-width: none` +
   `::-webkit-scrollbar { display: none }`) — the page itself must not show a
   vertical scrollbar.
4. **A `.txt` is input text, not a document.** The front reads an uploaded
   `.txt` client-side into the input `TextArea` (its name is never shown) and
   never posts it to `/api/mask-file`; only `.docx` goes to the backend.
   Masked text is always downloadable as `.txt`. The result label reads
   `N фрагментов`; the `Tooltip` body (`shared/mask-stats.ts::statsBreakdown`)
   lists `Тип: occurrences (uniques уникальных)` per label, and on demasking
   appends a `Не применено N:` block of key values whose placeholder was absent
   from the masked input (no tooltip when `N = 0`).
5. **The theme switcher is icon-only `Tabs` with `Tooltip`, and theme state
   lives in `next-themes`.** `shared/ui/theme-switcher.tsx` uses `Tabs` with
   **no `Tabs.Panel`** (the selection is a `setTheme` side-effect) and one icon
   per `Tabs.Tab`; the name is shown only in the hover `Tooltip`. `next-themes`
   already persists the choice to `localStorage` (default `storageKey: "theme"`)
   — per browser, not per account; there is no server-side/user DB storage and
   none is planned. Render `"system"` until mounted (`useEffect`), or the
   server-rendered selected tab mismatches the client.
6. **The two top-level modes are switched by a dropdown inside the brand, not
   `Tabs`.** `shared/ui/brand.tsx` renders the unchanged РОСХИМА logo, the
   small Каштанка dog mascot, «Маскировщик документов Каштанка» and a clearly
   labeled «Режим: …» tertiary HeroUI `Button` with a dropdown cue. It opens a
   `Dropdown.Menu` on hover or press via `shared/ui/hover-dropdown.tsx` (the mode items are
   `menuitemradio`). The upload header keeps only the existing «Инструкция»
   help entry; do not restore the retired Info disclosure or its timer.
   Keep the header non-shrinking and preserve each editor draft on mode changes.
   In DOCX review, step 3 exposes the recovery-keys
   download alongside the always-visible final DOCX action. Keep the download
   and upload actions readable at narrow widths. Mode state is per-mode:
   `features/masking/use-masker-workflow.ts` keeps
   `Record<AppMode, ModeState>` and an `update(patch)` helper, so **switching
   modes keeps both drafts** — never reintroduce a reset-on-switch.
   «Выбрать другой файл» in either document review explicitly clears the
   masking draft and native file input, then returns to the upload screen
   with the default Word tab. Apply asynchronous review updates only while
   their source file is still selected.
7. **Tab title and mode persistence.** `document.title` is always
   `Каштанка / Маскировка` or `Каштанка / Демаскировка` (never the old
   em-dash form); the static `<title>` in `app/layout.tsx` is only the
   pre-hydration label — there is deliberately **no `metadata.title`**, because
   Next 16/React 19 re-applies a metadata title after hydration and would
   overwrite the client-set per-mode title. The last mode is stored in
   `localStorage["docmasker.mode"]` and restored on load; the restore and the
   title write live in one `useEffect([mode])` so they cannot disagree.
8. **Keys are validated on both sides.** Backend `validate_keys_yaml`
   (`back/src/masking/mapping.py`) rejects empty/malformed YAML, unknown
   sections, non-list sections, empty values, duplicate values within a
   section and a duplicated section name, raising `KeysValidationError` → 422
   with a Russian `detail`. The front mirrors all of it in
   `shared/api/mask.ts::validateKeysYaml` — run **on every keystroke** (derived
   from `demaskKeys`, not on submit) — and both the module and the page import
   the generated label catalogue (`labels.generated.ts`) and the `Профиль` marker
   (no version keys — the pre-prod v2 envelope was retired). An invalid keys editor gets
   `aria-invalid` and a red inline message, and the request is never sent. The
   keys file is `.yaml` on **both** load and download (`.yml` also accepted on
   read). File results carry a required, validated `manifest.json` whose
   `statistics` (incl. `unused_keys`) is the single source of UI stats —
   never headers or placeholder counting; a missing/bad manifest is a clear
   error, never "0 entities".
9. **Proxy timeouts are bounded; jobs carry long work.**
   `src/instrumentation.ts` sets a finite global undici Agent
   (`headersTimeout: 60_000` / `bodyTimeout: 600_000`) — an outer net only;
   the old `0`/`0` unbounded dispatcher and `maxDuration = 3600` are gone.
   The **canonical** map is `shared/api/timeouts.ts`: 15 s JSON/job, 120 s
   upload, 300 s result, 20 min overall client job-wait.
   `shared/api/proxy.ts::postToBackend` applies `timeoutForRoute()` plus the
   incoming request's abort signal (`AbortSignal.any`), streams responses
   through `new Response(response.body)` and forwards `X-Request-ID`; file
   routes forward multipart unchanged (`duplex: "half"`, no `formData()`
   rebuild). `timeouts.test.ts` tests the route→timeout mapping.
   `app/api/jobs/[...path]/route.ts` proxies the job API. Long operations never
   depend on a held-open HTTP connection — they go through `/api/jobs`;
   `waitForJob` polls `status_url` with backoff under `JOB_WAIT_TIMEOUT_MS`
   and unpacks the flat result ZIP.

10. **Job Cancel / resume (Phase 2).** `use-masker-workflow.ts` tracks the
    active `JobAccepted` in `ModeState` and
    `sessionStorage["docmasker.activeJob"]` (only the opaque id — never
    input/keys/PII). While a job runs, the file button in both modes becomes
    «Отменить задание» and calls `DELETE /api/jobs/{id}` (`cancelJob`); an
    `AbortController` only stops polling, it does NOT cancel the server job.
    On reload the active job is resumed; file-job results (ZIP without
    `result.json`) clear cleanly with a message. `endJob()` clears the id on
    terminal state or explicit dismissal.

11. **Manual entity correction is client-only and text-only.** The backend never
    sends spans (F-09), so `corrections.ts::deriveEntities` aligns the masked
    text with the original input + keys file once; from then on the entity list
    is the source of truth and `remask` regenerates result, keys and stats from
    the untouched original (document-order numbering, exact-value dedupe,
    `Профиль: russian-default` marker, generated section titles). Changing a
    label, moving/adding from a selection in the original, deleting and
    «Сбросить правки» all go through the hook — never send corrections to the
    backend. The result keeps its visible read-only `TextArea` (e2e reads it
    with `inputValue()`) and offers entity chips below; the original pane
    mirrors spans with a highlighted copy behind a transparent textarea (same
    typography, scroll synced). A transparent hotspot copy over the result
    shows the original value on hover and opens `EntityContextMenu` on a left
    click with exactly three actions: confirm masking of the current selection,
    unmask, and «Изменить…». The latter opens `RangeEditor`: a value must stay a
    contiguous substring of the original, so its boundaries move by whole
    words (expand/shrink left/right) or merge with the selection in the
    original pane; Save/Cancel, Escape and outside click close it. A `.docx`
    result cannot be rewritten client-side: only its source preview highlights
    the original key values; entity editing stays text-only.

## Commands (from `front/`)

| What                             | Command                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| Install                          | `bun install`                                                                           |
| Dev server                       | `bun run dev`                                                                           |
| Production build                 | `bun run build`                                                                         |
| Lint (fix) / lint check          | `bun run lint` / `bun run lint:check`                                                   |
| Format / format check            | `bun run format` / `bun run format:check`                                               |
| Typecheck (`bun check`)          | `bun run typecheck`                                                                     |
| Unit tests (bun test, happy-dom) | `bun run test`                                                                          |
| Coverage + threshold gate        | `bun test --coverage --coverage-reporter=lcov` then `bun scripts/check-coverage.mjs 65` |
| e2e (needs a running stack)      | `bun run test:e2e --project=smoke` with `E2E_BASE_URL`                                  |

Notes:

- `bun run format` (oxfmt) may rewrite line breaks in untouched files — check
  `git status`/`git diff` afterwards and restore foreign files.
- Unit tests live in `__tests__/` next to the code and run via `bunfig.toml`
  with happy-dom (`src/test-setup.ts`).
- The Playwright `smoke` and `xlsx-review` projects target a running stack.
  Use the profile screen and atomic document/YAML picker in both projects.
  See `docs/TESTING.md` for the synthetic PDF and CI environment.
  The `local.playwright.config.ts` is a local-only helper
  (not committed). Probe files (`*-probe*`, `probe/`) are excluded from
  discovery and Git. CI lists the spec files explicitly so a renamed
  `rerender-smoke.spec.ts` cannot silently drop out of the suite.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## DOCX review flow

`features/masking/docx-review-workspace.tsx` is the review presentation and
`use-masker-workflow.ts` owns proposal/decision state. The original `File`
remains in browser state until the user resolves every proposal and exports.
Large documents use the existing `review_docx` job and expose safe status
polls to an indeterminate preparation/progress bar; small documents keep the
synchronous API and show the indeterminate bar while the request runs. Open
step 2 only after proposals are fetched and parsed.
Review controls use the installed HeroUI v3 primitives (`Card`, `Button`,
`Tabs`, `Dropdown`, `Checkbox`, `Chip`, `Popover`, and `Menu`). Use the standard
card surfaces, title and description slots, and button variants. The filter
and type menus use a tertiary button like the mode menu. Keep the step and
preview tabs on HeroUI's default list container and indicator. Custom styling
handles layout, neutral card selection outlines, and exact preview highlights.
Check both themes, including text on the rendered Word page. A proposal's
clickable header is a HeroUI `Button`, whose fixed
`2.25rem` height would clip a long fragment inside the card's `overflow: hidden`;
`.review-card__select.button` therefore sets `height: auto`, `align-items:
flex-start` and wraps text so the card grows with its content and the sidebar
scrolls instead. Selecting text in the source preview opens the entity picker
automatically on left-mouse `mouseup` (right-click still works): `DocxViewer`
resolves the single-paragraph range to a `ReviewTextSelection`, and the HeroUI
`Popover` trigger is a zero-size fixed point at the cursor so the menu appears
where the user selected, not at the sidebar. Both choosing a type and
«Отменить выделение» clear the DOM selection. The final DOCX preview highlights
every generated placeholder from the result keys via the existing `highlight`
prop (`placeholdersFromKeys`); this is screen-only DOM marking — the downloaded
file is untouched and `@media print` removes the marker background.
Preview marks use exact OOXML paragraph locator/text matching in
`shared/ui/docx-viewer.tsx`; if the rendered paragraph cannot be proven to be
that source paragraph, do not draw a guessed highlight.
`docx-preview-layout.ts` tags renderer-created tab glyphs using its installed
element-factory contract. Coordinate helpers exclude only those layout nodes,
including in manual selections. Preserve literal source whitespace and exact
paragraph/code-point matching; never replace this with fuzzy text lookup.
`/api/review-docx` and `/api/apply-review` are streaming same-origin proxies.
Amounts are explicitly opt-in and status badges must not imply a confidence score. In the loaded
review list, clicking anywhere on a proposal card, including its blank padding,
selects and centers that proposal; nested actions retain their own behavior.
Accepted proposals collapse into one expandable stack above pending
and rejected cards. Keep the selected pending card (or first pending card) open
directly below the stack with its decision and range actions visible. Selecting
an accepted source highlight or navigating to it expands the stack. Selecting a
proposal expands only that card; it must not open the boundary editor. Boundary
controls open only through the explicit «Изменить фрагмент» action. Before
detection, present a clear proposal-review step and an explicit analysis action.
The server-owned review uses the same accepted stack. Its Word automatic matches
share a decision by exact text and type, with monetary occurrences and manual
selections remaining independent.
Choosing a proposal in the marked-source view centers its exact highlighted
text and pulses an outline around it. Respect `prefers-reduced-motion` with a
static outline. Changing a proposal's data type is a separate, deliberate
operation: the reviewer edits and inspects the full text, chooses a catalogue
type, then confirms it. Never infer or switch a type from edited text. A
confirmed type change applies to the exact-text/type group, resets its decision
to pending, and is included in the next preview/export; block it if its ranges
overlap another proposal.
The operator may search the whole original DOCX case-insensitively and select
a catalogue type before applying the result. Search hits must come from the
backend's structural OOXML locators, appear as exact source highlights, and be
added together as accepted proposals only after the explicit «Маскировать все
совпадения» action. Leave overlapping existing proposals unchanged and report
how many hits need boundary review. Keep the search panel collapsed to its
loupe button after each search; retain the result count and apply action beside
the collapsed control so the reviewer can return to the proposal list.
Except for independently reviewed money proposals, exact repeated proposal text
with the same data type is one review decision:
accept/reject it as a group. When a reviewer changes a proposal's boundaries,
rebase matching repeated occurrences to that exact text where it occurs in each
source container; reset those decisions to pending until the reviewer accepts
the corrected group. Never merge across different text values or data types.
The «+ слово слева/справа» and «− слово слева/справа» controls only change
proposal boundaries; they must never accept it. Keep the accept action visible
after a boundary edit so acceptance remains a separate operator decision.
After detection, review the marked source without building a DOCX/YAML bundle.
Prepare the optional provisional result/keys only when their tab is selected, or
when all decisions are resolved. Keep download disabled while any proposal is
pending. A three-tab preview switch shows the marked source, generated DOCX, or
the YAML demasking keys; warn that the keys contain originals. Invalidate the
generated result whenever review decisions or effective replacements change. If the result preview is
selected, rebuild it automatically and keep that preview selected while it
refreshes. An initial automatic result must not override an explicit source-tab
choice while its request finishes. While preview preparation is busy, keep
manual entity choices disabled with a visible waiting status rather than
closing the menu and silently ignoring the choice. DOCX acceptance readiness
and its delayed-response browser regression are specified in
`docs/DOCX_SUPPORT.md` under Human review. Manual text selections use the context menu and
`/api/review-selection`; only exact
unique paragraph matches may become proposals. Download only after all
decisions are resolved and the user selects the explicit download action.
Step 3 uses `ReviewResultActions` for the separate DOCX and YAML downloads, a
ZIP with both, print, and email-draft actions as described in
[DOCX support](../docs/DOCX_SUPPORT.md#human-review).
«Печать» is enabled only when the final DOCX tab is open;
print media hides the header and proposal sidebar. «Подготовить письмо» is
enabled only for a resolved, generated result: it downloads the DOCX and opens
a prefilled `mailto:` draft. The operator must attach the downloaded file
manually because browsers do not support automatic `mailto` attachments.
After detection, a persistent bottom bar keeps sidebar arrow controls available
on every step, including step 3. Navigation among steps 1–3 preserves proposals
and decisions; step 3 stays locked until every proposal is resolved and opens
on the generated DOCX with its preview-only placeholder highlights; its tabs
can still switch to the marked source or demasking keys. The
filename subtitle remains neutral while the reviewer moves between steps.
Center «Каштанка» beneath the brand descriptor.

## DOCX money source coordinates

`shared/ui/docx-coordinates.ts` owns original code-point ↔ DOM UTF-16 offsets,
exact substring and grapheme-boundary checks. Use it for Word selection,
highlights and boundary edits; never normalize source offsets or pick a nearby
occurrence. Cross-paragraph/cell selections show an error. Automatic amount
marks use exact `mask_ranges`; manual edits clear those ranges and money fields,
remain pending, and send `review_kind=manual`. Conflicts preserve decisions.
Only amount proposals have independent per-occurrence accept/reject decisions;
other entity grouping and XLSX behavior stay unchanged. `docx-money-review.ts`
provides location warnings for compatible nonaccepted canonical copies. The
coverage notice and source/result binding limits are specified in
`docs/DOCX_MONEY_REVIEW.md`. Regression: `e2e/docx-money.smoke.spec.ts` downloads
and inspects the actual DOCX, not just its preview.

## XLSX money review

`xlsx-money-review.tsx` renders the separate read-only money response within
step 2. Keep decisions and selected money IDs outside the legacy masking array;
only the display adapter may use the existing viewer cell navigation. Do not
include money in preview/export requests, legacy bulk acceptance or mask
statistics. `docs/XLSX_MONEY_REVIEW.md` owns statuses, coverage and scale warnings.
The delayed-response smoke test confirms readiness and independent duplicates.

## Optional XLSX monetary masking

- Keep monetary decisions independent, source-bound and separate from legacy
  entity decisions. New-file `Выявлять суммы` is off; toggling or rerunning
  analysis invalidates monetary decisions, downloads and plan acknowledgement.
- The standard HeroUI preflight card/modal must show changes, copies and
  refusals before generating the result. It cannot bypass backend validation.
  Use measured scan progress and indeterminate preparation bars appropriately;
  a visible `Label` already supplies the progress bar accessible name.
- Canonical export/recovery behavior and limits: `docs/XLSX_MONEY_EXPORT.md`.
  Preserve independent Word behavior and run both formats' browser regressions.

## Attribute selection before review

`review-type-picker.tsx` uses the format-specific server policy and standard
HeroUI CheckboxGroup composition. Amounts have one state in `selectedTypes`.
Set changes clear decisions/results and discard late responses; another variant
reuses the immutable original session. Restrict manual menus to active types;
keep server export validation authoritative. Applied-type counts come from the
result manifest. Preserve the exact separate-YAML warning and sheet-name limit.
See `docs/REVIEW_TYPE_SELECTION.md` and its Russian user guide.

The type picker's grid must respond to its panel width, not viewport breakpoints.
Keep checkbox labels shrinkable/wrappable and retain sidebar content insets;
Word step 1 scrolls within its card. Layout regressions cover both formats and
themes at 1440/1024/390 px in `attribute-selection.smoke.spec.ts`.

DOCX body paragraph indexes must enumerate only rendered article paragraphs,
not page headers, footers or appended notes. Use the same body scope for review
markers and result navigation; keep exact source text/range validation and do
not fall back to another equal occurrence. The header regression downloads the
DOCX and verifies that only the second identical body amount was replaced.

On Word step 2, hovering/focusing a review card previews its exact source
fragment without selecting/reordering the review draft or accepting a decision.
Keep this navigation local: no analysis/export request. A fresh hover must
re-center the same target after manual scrolling; explicit selection and step
changes clear the hover target. Preserve the active result/keys tab.

Exception proposals require self-reported employee full name/email in the
shared Word/XLSX form. Validate them client/server, include them in explicit
consent and both notification bodies, and never store/log them. Delivery tests
mock the transport; do not send synthetic requests to a real administrator.

## Help and authored release history

Keep the quick-start modal/header trigger in `welcome-guide.tsx`. Its details
use a browser-scoped auto-open preference for temporary access and an
account-scoped preference for Telegram access. Temporary subjects rotate at
every sign-in.
The details
switch inside that same modal via `help-center.tsx`, never a nested modal or
workflow reset. Canonical operator content and release data are separate JSON
files under `shared/help/`; maintenance/schema/audit live in `docs/HELP_CONTENT.md`.
The «ИБ» tab renders the dated security inventory from `security.ru.json`. Keep
implemented measures, observed deployment settings and unresolved limits distinct;
update it with verified security changes and never publish private configuration.
Published history requires real version/date; local unconfirmed work stays in
`draft`. Keep internal-only release exceptions explicit. Preserve keyboard,
Escape and focus restoration across view changes and dismissal. Use small
aria-hidden Iconoir icons with visible text and standard HeroUI surfaces/tokens.

## Reopen completed review

Step 2 always opens the original marked source in DOCX and XLSX, including
when returning from a generated result or key preview. Preserve the immutable
source and existing decisions; manual changes invalidate the old result/keys.
Regression: `e2e/reopen-review.smoke.spec.ts` uses actual downloads before and
after manual additions for organizations and another catalogue type. Monetary
XLSX manual assignment remains excluded; do not bypass its separate validator.

Manual XLSX monetary selection uses the existing type menu for a single cell or
exact text fragment, then a pending monetary card. Keep these selections separate
from legacy assignments and clear them on source/type resets; preserve them only
for matching-source review refreshes. See `docs/XLSX_MONEY_EXPORT.md`.

The Excel step-2 section switch pulses only the active button label through
`aria-pressed`. Keep the HeroUI surface unchanged and honor reduced-motion
preferences. See `docs/USER_GUIDE.ru.md`.

## Scanned PDF MVP (0.3.0)

`features/pdf-ocr/` owns page-local raster review and manual confirmation of
partial OCR pages. Draw warning coordinates separately from mask proposals,
and center them in the raster viewport from the page warning. Keep the export
action and remaining work above the scrolling proposal list. Keep the workflow separate from Word and Excel
decisions/keys. Reuse job polling, HeroUI surfaces and review quality
statistics; fetch canonical pages on demand. A region edit is pending, zoom
never changes source coordinates, and failed pages require explicit manual
completion. Irreversible PDF without keys remains the default; explicit pixel
recovery uses the separate `pdf-ocr/recovery.tsx` component and key schema in
`docs/PDF_RECOVERY.md`, never Office mappings. Parent-supplied complete pair or
archive suppresses its internal uploader. Source/key changes invalidate late
requests/results without remounting other drafts. Keep whole-card PDF entry
picker/drop admission shared and reject ambiguous lists before replacement.
Do not add a text search layer. See
`docs/PDF_OCR_MVP.md` and `docs/PDF_OCR_MVP.ru.md` for the release contract.

`features/pdf-to-docx/` owns correction of OCR blocks and creates a new DOCX or
text-only XLSX File. The common PDF hub keeps this panel mounted across output
changes and hands it to existing format review via `importMaskingFile`, which
must preserve the separate demasking draft. PDF-imported Excel may merge only
source-bound pending monetary hints after ordinary analysis with amounts
selected; exports remain server-validated. See `docs/PDF_TO_DOCX_MVP.md`.
PDF region review reuses the accepted-proposal stack; after a decision, raise
the next pending card and center its canonical source region, including pages
loaded asynchronously. Do not scroll the whole application to do this.
Manual covering masks use `pdf-ocr/model.ts` for explicit merge ownership,
restoration to pending after edits, and complete area text from immutable OCR
words. Hide absorbed child cards/overlays, retain them in server decisions, and
count the covering region once. See `docs/PDF_OCR_MVP.md`; do not weaken the
separate Word/Excel overlap rules.
Conflict navigation highlights both regions and centers their combined bounds.
See `docs/PDF_OCR_MVP.md`.

PDF conversion uses `OcrPageEditor` for cell correction, not masking decisions.
Keep its address layout aligned with the XLSX builder. The scan/editor separator
resizes only these panes and supports pointer capture and keyboard arrows/Home/End.
Working panes consume remaining height; the page confirmation footer never grows
to fill the workspace. On narrow screens retain both drafts behind pane buttons.
Use explicit width breakpoints here: the application's sm/md tokens are zero.
Correction, page acknowledgement and subsequent mask acceptance remain distinct.
Conversion smoke tests await the successful conversion response before asserting
the format-review handoff; network latency must not be mistaken for lost state.
OCR cell acceptance advances to the next pending structural cell, including a
wrap to earlier pending cells. Merged covered cells are not separate decisions.
Keep page-local progress in the conversion workspace across page navigation;
clear it for a new source/analysis. Bulk acceptance is page-scoped, disabled for
unsaved edits, and never acknowledges the entire page or accepts masking.
See `docs/PDF_TO_DOCX_MVP.md` for correction and layout limits.

## Operator selection profiles

`features/masking-profiles/` owns the full pre-analysis screen, configuration-only
browser preferences and immutable applied snapshot. Backend registry/templates
remain canonical. Keep draft settings separate from active review; only the
explicit rerun action may reset decisions. The retired detector-profile/YAML
contract must not return. See `docs/MASKING_PROFILES.md` for flag, persistence,
format handoff and validation rules. Grouping is a separate, unstarted stage.
Catalogue load errors must offer an in-place retry so the selected file and
processing profile survive a transport failure. Keep analysis gated on a
successful catalogue response.

The DOCX review grid has exactly three direct layout children: a full-width
header group, the document pane and the review sidebar. Put profile/status rows
inside that header group; an extra direct child collapses the explicit step row
and lets its visible content overlap the panes. See `docs/MASKING_PROFILES.md`.

PDF conversion passes an already selected profile to Word/Excel review. With
that imported profile, start existing analysis once for that exact source,
without reopening the picker or accepting masks. Direct uploads keep their
profile screen; the handoff contract lives in `docs/PDF_TO_DOCX_MVP.md`.

## Test-only corporate palette

`CORPORATE_PALETTE_TEST=true` gates both the head bootstrap and the palette
chooser on login/application pages. `data-theme` owns only `default/corporate`;
next-themes keeps the independent light/dark class. Never add a palette-specific
workflow key or remount the workflow. Use `shared/ui/button.tsx` for Button
presentation: it promotes legacy aria-disabled controls to HeroUI native disabled
after hydration in corporate mode, retaining the existing default SSR workaround.
Role colors live in globals.css, not page components. See `docs/CORPORATE_PALETTE.md`.

For a parallel flag-off dev instance use `NEXT_DIST_DIR=.next-palette-off`; it
keeps its build cache and lock separate from the primary acceptance instance.

Corporate selected proposals/fragments use neutral gray in both appearances,
following the owner acceptance correction; do not restore the warm PDF reference.

Keep known PDF job rejection codes explicit in `shared/api/jobs-types.ts`;
`pdf_page_limit` must explain the existing limit instead of suggesting an
identical retry. Never interpolate unknown backend codes or values into errors.

When the palette flag is enabled, absent/invalid/blocked storage defaults to
corporate before paint; an explicitly saved default/current choice wins. With
the flag off, force current and hide the chooser regardless of storage. Preserve
the provider initial context used by the native-disabled hydration workaround.

## Protected document transport

All protection profiles use the same Office picker, server review and confirmed
result layout when Office stages are enabled. Use the server's import flags
for this picker. Route PDF scans and Office ZIP archives from this picker
to their existing workspaces. Reuse the same size checks as the dedicated
entries and keep the selected profile on the submitted job. Keep one recovery
picker, key editor and result pane across profiles, with Word and Excel previews.
Preserve each mode's in-memory draft.
Changing modes closes the document overview and opens the destination workspace.
Defer the masking result transition while recovery is active.
Pass the current protection profile on admission and preserve the bound profile
when resuming a review. If a protected route is unavailable, surface the refusal.
Keep the RTF pilot limitation visible. RTF
refusal messages use fixed codes and direct users to save Word exports as DOCX.
Never equate a proposal decision with confirmation or regenerate downloads in
the browser. Password protection may wrap authorized download bytes locally without regenerating the masked document. Printing must fetch the authorized confirmed result into an isolated
print frame; never print the source review page. Preserve legacy value-only recovery and distinguish exact-original
capsules from PDF pixel keys. See `docs/OFFICE_STAGES.md` for the stage contract.

`shared/ui/upload-dropzone.tsx` is presentation only for Office/text, common
recovery and PDF entry/recovery. Reuse the owning picker and whole-pane drag
handlers; never introduce a second parser or file input. Its decorative contour
pulses only while empty and enabled, stops on focus/drag, and honors reduced
motion. Keep file rows noninteractive: a recovery pair is replaced atomically.
See `docs/RECOVERY_UPLOAD.md` for the shared visual states.

`features/masking/recovery-upload.ts` owns shared recovery admission for picker
and capture-phase pane drop. Never silently take files[0], reuse a prior source's
keys, or pass arbitrary ZIPs to JSZip before bounded directory inspection.
Commit a complete validated selection atomically; preserve valid drafts on
refusal. Keep the parent-controlled `PdfRecovery` mounted across mode/review
changes, without a second uploader or hidden duplicate Office viewers/ref owners.
PDF envelope inspection is routing only; the PDF server owns pixel validation.
See `docs/RECOVERY_UPLOAD.md` for limits, staging and integration boundaries.

The BFF validates the signed session and same-origin mutations, then overwrites
private bridge/session headers. Never forward browser-supplied authority. Keep
all file/key responses uncached and Word preview output sanitized before DOM
attachment. The server remains the authorization boundary (`docs/SECURITY.md`).

## Secret presentation

`shared/ui/icons.tsx` retains the ordinary Iconoir SVG and supplies a separate
original `game-icon.tsx` drawing, selected only by `data-secret` CSS. Use this
adapter for interface icons; do not restyle SVGs inside document renderers.
Retain the semantic action of each pictogram: PDF uses a flatbed scanner,
search a magnifier, recovery a key, upload/download directional tray arrows.
Do not substitute decorative game props for action symbols or alter brand assets.

`secret-state.ts` / `secret-provider.tsx` own the independent browser-only
presentation preference and login mascot sequence. Never put it in `Palette`
or a workflow key. `data-secret` is bootstrapped in head and `secret.css` styles
the entire existing app; exit must preserve the mounted workflow, source bytes,
viewer instance, decisions, profile/OCR draft and result. Keep ordinary palette
and next-themes storage unchanged. Restrict game fonts, angles and art to UI
surfaces, never source document/canvas/scan geometry. No auth or API admission
depends on this preference. Asset provenance, operator instructions and tests:
`docs/SECRET_PRESENTATION.md`.

`SecretSnow` is deterministic background-only decoration. Keep it aria-hidden,
noninteractive and below working content; disable it for reduced motion and
printing. Never insert particles inside a viewer or exported document.

Keep the narrow secret header action group wrapped as controls are added.
Unified Office uses the combined FormatIcon office symbol. Keep drop overlays
noninteractive and shared with parent admission; recovery status and real
download links retain their semantics. Narrow secret PDF step 3 puts delivery
controls before its native canvas with CSS only.

The security help page keeps both owner-supplied Roschim logos unchanged: the
ordinary logo on a light backing, the separate neon logo on dark in game mode.
Root data-secret CSS selects the image without remounting the workflow. Scoped reading styles live in
`shared/ui/security-guide.module.css`; preserve all authored inventory text and
visible limitations when changing presentation. See `docs/HELP_CONTENT.md`.

Keep the strict workspace mounted while switching to recovery. Advertise strict scans only with strict_pdf and mark both review and export. Capture download policy before asynchronous archive creation.
Keep password-protected pair ZIP delivery available beside the ordinary action.
A locked processing profile must still allow changing optional delivery protection.
Uploaded TXT shares one in-memory review. Keep protected analysis on its bound
Office TXT route and keep document, YAML and ZIP disabled until confirmation.
See `docs/OFFICE_STAGES.md`.

Show the two-hour Office upload deadline in both profiles and review screens. Never imply that the server deletes downloaded copies.

The Office delivery overview uses HeroUI Table, Checkbox, Chip, Card and AlertDialog.
Row activation opens its masked preview. Checkboxes are for deletion only.
The owner-scoped overview omits decision text and uses the existing result,
key, archive and deletion routes. Keep the source review mounted when opening
the overview from the header. Print confirmed output and send through the
operator's mail application. See `docs/OFFICE_STAGES.md`.

The ИБ tab opens the corporate connection brief and backlog as subpages of the
same help dialog. Keep focus on the new heading and restore it to the opening
button on return. Corporate Markdown downloads use the same authored data as
the displayed page. Use dated highlights only for verified controls and keep
work in progress in the independent backlog. See `docs/HELP_CONTENT.md`.

The operator queue belongs to the existing «Документы» overview. Reuse Office,
ZIP and PDF review entry points. Opening or leaving a queued PDF review never
resubmits OCR or cancels that analysis. The profile belongs to the admitted
file. See `docs/OFFICE_STAGES.md`.

## Operator queue removal

OperatorQueue confirms individual/all removal and reports pending or partial
cleanup. Bulk removal uses the server queue endpoint, including non-visible
entries and all profiles; never enumerate only the current list in the browser.
Do not clear pending uploads while submission is in progress. Preserve PDF
resume, the retained-document list, drafts and batch callbacks when changing it.

Protection profile cards reveal their usage annotation and enlarge the whole
portrait frame on hover or visible keyboard focus. Use `data-focus-visible`
so pointer focus does not resize a card when the operator confirms the profile.

The security guide animates only the ordinary Roskhim emblem; its wordmark stays static and reduced motion disables rotation.

`SecurityLogo` shares the animated emblem and static wordmark between security overview and backlog headers.

The capabilities header and classic login mascot use the same walk cycle in
`/kashtanka-walk.webp`. Use a `<picture>` source with
`prefers-reduced-motion: no-preference` and keep the original portrait for
reduced motion. Keep the classic mascot inside its existing button so the login
sequence still works.

Queue B presentation lives in `queue-dashboard.tsx` and `queue-model.ts`.
Keep stable kind/ID row keys and surviving admission order during polling.
Desktop details stay visible; narrow layouts use Drawer. Percentage values must
be measured; expiry is a server deadline, never a processing duration.
Use HeroUI ProgressBar for row progress; hide it for non-running or expired
rows. Synthetic fixture expiry must be captured once, never refreshed by polling.

Queue-wide removal belongs in the neutral queue actions menu. Keep the explicit
AlertDialog confirmation; per-document delete triggers remain secondary.

Bulk queue admission validates the selected masking attributes for each pending
format before upload. Preserve each file's protection profile and keep only
unsubmitted files pending after a partial failure.

Use the compact ProfileScreen queue variant only during queue admission.
Its HeroUI modal scrolls as a whole on small screens. Keep the read-only
protection chip separate from masking radio options and show selected categories
and submission scope together on desktop.
