# Operator masking profiles — 0.4.0

[Русский](MASKING_PROFILES.ru.md). This is stage 1 of the maintainer's final
profile specification supplied on 2026-12-08. Entity grouping is explicitly a
separate, unstarted stage. The maintainer authorized commit, push and the
0.4.0 release on 2026-12-08. Baseline: `feature/kashtanka-pdf-ocr-mvp`,
`feebd535768914965a85262b3512c3f8bdd85f8d`, initially clean. Task branch:
`feature/masking-profiles`. This branch intentionally inherits the accepted
PDF baseline instead of the stale local `dev`; no unrelated work was reset.

## Existing architecture reused

- `masking/review_types.py`: supported/default format policy, canonical label
  titles from `config/masking/labels.yaml`, scoped warmed detectors and exact
  source/type analysis identity. Existing defaults and legacy API omission
  remain unchanged. No detector algorithms were changed.
- `use-masker-workflow.ts`, `docx-review-workspace.tsx` and
  `xlsx-review-workspace.tsx`: existing original source sessions, review,
  structural navigation, accepted stacks, export and recovery.
- `pdf-ocr/workspace.tsx`, `pdf-to-docx/pdf-to-docx-workspace.tsx`: existing
  bounded local OCR and corrected-source handoff; selecting a profile performs
  no OCR. Conversion keeps corrected pages mounted when switching destination.
- Existing browser settings (`docmasker.mode`, next-themes) established the
  browser-local preference mechanism. The maintainer explicitly approved
  browser-local custom profiles. There is no new DB, tenant model or profile
  service. Preferences are isolated by a server-derived opaque HMAC of the verified
  session provider/subject. Raw account IDs and tokens never enter localStorage.
  Renewed Telegram sessions retain their scope; a new temporary visitor gets a
  separate scope. Document access/auth is unchanged.

## Registry and immutable templates

`masking/profiles.py` projects actual supported IDs from `review_types.py`,
adds group/support/sensitivity/version metadata, and owns three immutable
built-ins. `GET /api/masking-profiles?format=docx|xlsx|pdf` serves it through the
existing authenticated same-origin BFF. This is an operator selection registry,
not the removed detector-wide `/api/profiles` API or YAML profile envelope.
Localized labels still have one source. New selectable IDs require registry
metadata/version review; they never silently expand saved custom arrays.

| Profile | Included categories | Left visible by default |
|---|---|---|
| AI | all available except amount (9 today) | monetary amounts |
| External recipients | personal/contact/banking types (8 today) | organizations and amounts |
| Public release | all available (10 today) | no supported category excluded |

This matrix was explicitly approved by the maintainer after the initial
conservative equal presets. Built-in revision 2 changes only selected categories,
not detector behavior. Revision 1 snapshots remain valid historical records;
existing review and saved custom full sets are never silently rewritten.
Legacy picker defaults stay unchanged. Bank details is one combined selectable type (supported
INN, KPP, BIK, accounts and cards); OGRN, birth dates, positions, passwords,
server names and arbitrary network addresses are not newly claimed. Links do
not mean that all bare domains/hostnames are detected. PDF inherits only the
same supported types and retains OCR limitations; XLSX tab names are unchanged.

## Preferences and workflow

`features/masking-profiles/model.ts` owns configuration-only records under
`kashtanka.masking-profiles.v1:<opaque-scope>` in localStorage. Each custom record contains a
full set, opaque UUID, name/description, schema/profile versions, `based_on`
and timestamps. Creation, clone, versioned edit and deletion operate only on
custom records. Built-ins are immutable. Unknown saved IDs are retained and
visibly block analysis until the user resolves them, rather than silently
expanding or discarding categories. Unsaved checkbox edits are not persisted.
The last explicitly selected saved template/profile is remembered. Malformed
storage and unavailable persistence have explicit fallback/error behavior.

`ProfileScreen` is a full scrollable workflow screen, using installed HeroUI
v3 controls and Iconoir icons only. Four purpose cards, grouped checkboxes,
inline custom editing and an undoable profile switch are shared across formats.
`sameAttributes` derives manual state from actual sets, independent of order.
Empty or unsupported sets cannot start analysis. No Automatic/Manual switch,
second reader, new detector or automatic acceptance is introduced.
On a brief connection failure or a 502, 503 or 504 response, the catalogue
GET is retried up to three times. If it stays unavailable, the screen offers
an in-place retry and keeps the document and its processing profile selected.
Analysis waits for the catalogue to load successfully.

Draft profile settings and applied configuration have separate lifetimes.
Opening settings during review changes neither decisions nor downloads.
Back returns to the intact review. `Repeat analysis` explicitly warns that
review/results will reset, then uses the original source with the new set.
There is no automatic merging of prior decisions. Existing epochs/abort
controllers continue protecting delayed analysis responses; snapshot requests
are cancelled on unmount. Changing the source creates a new draft using the
last saved profile. The profile screen can be disabled at frontend build/start
with `NEXT_PUBLIC_MASKING_PROFILES=false` to retain the previous picker.

PDF conversion chooses a profile before OCR. Corrected DOCX/XLSX is handed
into the ordinary profile/review flow with that draft preselected for the
output format; the operator confirms it there without repeating OCR. OCR
correction is not acceptance of masking proposals.

## Session snapshot and export authority

`POST /api/masking-profiles/snapshot` validates format, supported nonempty set,
registry/profile versions, current ruleset version and safe opaque ID; it canonicalizes ordering and
returns a deterministic configuration-only snapshot hash. No source, profile
free text or values enter this endpoint. Analysis requests carry this optional
snapshot plus the explicit existing selection. The server requires exact
snapshot/format/selection agreement before scanning. Sync results and durable
DOCX/XLSX/PDF results retain a copy in private result metadata. Job fingerprints
include supplied snapshot metadata. Existing jobs and sessions without it stay
valid; there is no migration or inferred historical profile.

The snapshot is descriptive metadata, **not an export permission**. Export
continues using the existing source SHA, selected types, analysis ID and exact
range validation. Its identity intentionally does not depend on a preference
name/version: equivalent real detector sets remain equivalent. Editing or
deleting preferences cannot mutate a copied applied snapshot or job artifact.
Keys, dependent-formula/chart safety, original TTL and archive structures are
unchanged. No profile keys or original values are added to exported files.

## Deferred scope

No scan for unselected sensitive categories is claimed: existing scoped
providers avoid that work, and PDF would need extra OCR/block processing to
provide trustworthy warnings. No fake "detected outside the profile" counts
are displayed. Static format limitations remain visible. Related-category
advice, new detectors, automatic entity grouping and its undo semantics,
cross-device synchronization and full hidden-data sanitation are deferred.

## Checks and next maintenance

Backend: `tests/test_masking_profiles.py` (registry/matrix, invalid/unknown/empty
sets, immutable canonical snapshots, direct API mismatch, legacy compatibility)
plus full existing suites. Browser CRUD is frontend-owned, so backend CRUD is
not falsely reported. Frontend: `features/masking-profiles/model.test.ts`.
Playwright: `e2e/masking-profiles.smoke.spec.ts` (CRUD, reload, empty scope,
manual state/undo, light/dark responsive layout, preserved review, two actual
Word/Excel variant downloads and correct/foreign YAML, real PDF download).

```sh
uv run --directory back pytest -q tests/test_masking_profiles.py tests/test_review_types.py
bun run --cwd front test
AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15002 \
E2E_BASE_URL=http://127.0.0.1:15002 \
PDF_OCR_ATTRIBUTES_FILE=/path/to/synthetic-all-types.pdf \
bun run --cwd front test:e2e --project=smoke masking-profiles.smoke.spec.ts
```

Full test results, screenshots and task-only diff are in the external local
acceptance report; skips remain skips. Update the bilingual guide and authored
release entry whenever behavior changes; do not describe unreleased work as
an already released version.

## Review layout regression

The profile status and step card share `docx-review__header`, one full-width
grid item, leaving the original header/content grid and stacked mobile rows
intact. Header counters use unpadded paragraph flow instead of nested
`Card.Content`; compact controls may wrap without clipping.
`e2e/review-layout.smoke.spec.ts` checks actual step-card height and pane
geometry on steps 1/2/3 for both Word and Excel at desktop/tablet/phone widths.
A zero-height card with visible overflow must fail even if its child header
reports a nonzero bounding box.

The duplicate step-3 `Create another variant` button has been removed from
Word and Excel. Use the existing upper `Изменить профиль` action for the same
original; `Выбрать другой файл` loads a different source.

## Compact profile workspace

The profile screen is centered at a maximum of 72rem. Purpose cards and settings
scroll within the body when space is constrained; Back and Analyze stay outside
that scrolling region. Long filenames are truncated with their full title.
`profile-density.smoke.spec.ts` covers Word, Excel and PDF at desktop, laptop
and phone dimensions. This layout does not alter profile categories or decisions.
