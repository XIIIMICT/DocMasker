# Kashtanka releases

## 0.5.7 — 2026-12-09

- Documents, previews, jobs and YAML require their owner; server sessions expire and logout revokes access.
- File/key responses are not cached; private spool permissions, cleanup and native helper environments are hardened.
- Word preview removes active and external elements; the retention notice now describes TTL accurately.
- Sign in again after upgrading. Legacy unowned artifacts remain inaccessible and expire normally. The 0.5.6 palette and reversible metadata are preserved.
- This release contains verified fixes, not a claim of full corporate security compliance. Remaining work: `SECURITY_NEXT_STEPS.ru.md`.

## 0.5.6 — 2026-12-09

- Current and corporate palettes on login and inside the application; corporate uses green actions with neutral surfaces and the existing layout.
- Corporate is the first-entry default; an explicit current selection persists in the browser. Light/dark/system appearance remains independent, preserving documents and review decisions.
- An explicit PDF page-limit explanation suggests splitting the document.
- Frontend-only release; backend/worker remain on 0.5.5. PDF region absorption is not included in this release.

## 0.5.5 — 2026-12-09

- Nonempty Author and Last saved by properties in DOCX/XLSX receive neutral labels independently of profile and amounts.
- Separate own YAML restores each exact value to its field; foreign or edited keys are rejected. Metadata-only recovery is supported.
- Empty/absent fields are not filled. Other Word metadata/history cleanup and existing Excel/PDF content processing remain unchanged.
- Keep the untouched downloaded document and its own YAML. Keys contain original data and must not accompany the masked document.

## 0.5.4 — 2026-12-09

- Word marked-source review no longer waits for provisional DOCX/YAML construction.
- Result/key views prepare their bundle on demand or after completed decisions. Duplicate requests and stale source work are prevented.
- Acceptance waits for the displayed source and structural markers, then works on the first click. Export validation and restoration are unchanged.
- Frontend-only update; backend algorithms, Excel and key formats are unchanged.

## 0.5.3 — 2026-12-09

- PDF → Word/Excel can accept recognized text for all ready pages in one action; OCR failures still require manual review.
- Conversion starts existing masking analysis with the previously selected profile, without a second setup screen. Findings remain pending.
- Narrow whole-cell estimate-heading rules handle known OCR errors, including Latin H for Cyrillic Н; other dictionary suggestions remain advisory.
- Compact footer and correction undo preserve usable table space on narrow screens. Standard document, YAML, ZIP, statistics, print and email-draft actions remain after mask review.

Text acceptance does not claim human inspection of every scan or accept masks.

## 0.5.0 — 9 December 2026

PDF to Excel checks every cell on the open page for protected finite-rule
OCR typos without selecting cells individually. One Text menu selects automatic,
suggestions-only or off mode. Page undo preserves later manual edits. PDF to Word
applies the same automatic rules to the selected cell's unsaved draft.

Improved immutable scan/cell navigation and stepped merged headers; words centered
on table separators no longer fail a page. Page acceptance sits beside single
acceptance and spelling status is visible without opening a popover. PDF startup
now distinguishes authentication/capacity/upstream errors and retains the file
for retry after re-entry.

Spelling uses the pinned local Russian Hunspell/project dictionaries. There are
no external text services or document learning. Automatic replacements are finite
ordinary-word rules; numbers, identities and ambiguous tables still require scan
review. OCR edits never accept masking decisions, and page acknowledgement remains
explicit before conversion. Existing uploaded DOCX/XLSX masking is unchanged.

## 0.4.2 — 8 December 2026

PDF-to-Word/Excel cell acceptance now selects and centers the next pending
cell. A page-scoped bulk action reviews current cells without acknowledging
the entire page or accepting any masking proposal. Equal values remain
independent and merged covered cells are excluded. Review progress survives
page navigation and resets for a new source or analysis. Bulk acceptance is
disabled while an edit is unsaved. This release changes the frontend only.

## 0.4.1 — 8 December 2026

PDF-to-Word/Excel correction now provides editable cells with explicit Replace,
Accept and Cancel actions. Unambiguous ruled tables retain rectangular merged
headings; unresolved structures remain lines with a visible warning.

Scan and editor fill the remaining workspace height, with a pointer/keyboard
resizable divider on desktop and separate pane views on phones. Page confirmation
and conversion controls remain visible. Failed scan loads offer an explicit retry.
The profile screen is centered and more compact.

OCR correction is separate from masking acceptance. Every page still requires
inspection before the normal Word/Excel review. OCR can misread numbers; generated
Excel values remain text. YAML restores the corrected new document, not the scan.

## 0.4.0 — December 8, 2026

Word, Excel and PDF now share a pre-analysis masking profile screen. AI selects
all supported categories except amounts; external recipients excludes
organizations and amounts; public release selects all categories. Custom
profiles are stored in this browser, without document contents. Profiles select
categories, never accept findings. Editing settings preserves review; rerunning
analysis explicitly resets decisions against the original.

Aligned the profile/step header with the review panes and removed the duplicate
variant button; use «Изменить профиль» for another selection on the same source.
PDF recognition respects horizontal table-cell rules and visual line breaks:
stacked numbers no longer form a false passport. Wrapped names/addresses remain
supported. Re-analyze PDF after upgrading; manually review passports split across
visual lines. OCR and unsupported-part limits remain unchanged.

## 0.3.0 — December 8, 2026

Added experimental scanned-PDF review with the existing attribute catalogue,
independent occurrence decisions and manual regions. Accepted proposals move
to the shared stack; the next card rises and its page region is highlighted
and centered. PDF output is a fresh irreversible raster document, without
original OCR text, metadata, attachments or restoration keys.

The PDF hub also offers Word + YAML and Excel + YAML. Correct OCR text and
simple tables, acknowledge every page, then use the existing complete format
review, document/keys/ZIP delivery, statistics, print and email draft actions.
YAML restores the corrected new document, never the source scan/layout.

Amounts remain opt-in. OCR-generated Excel preserves text without formulas;
supported integer prices become pending proposals only. Complex tables and
OCR errors require manual review. See [PDF OCR](PDF_OCR_MVP.md) and
[conversion](PDF_TO_DOCX_MVP.md) for limits and coverage.

## 0.2.2 — December 8, 2026

Removed the Info button, inline mode banner and its timer. The existing
instruction dialog remains the help entry. Excel money cards omit raw number
format codes, format IDs and locale diagnostics while preserving values,
currency, detection reasons and scale warnings.

## 0.2.1 — December 8, 2026

On Excel step 2, only the active data/money section label gently pulses.
Switching sections transfers the animation; standard HeroUI button styling
is preserved. Reduced-motion preferences disable the animation.

## 0.2.0 — December 8, 2026

Added manual Excel amounts. Enable amounts before analysis; on step 2 select
one cell or an exact fragment in its text panel, then choose «Суммы». The new
card stays pending until explicitly confirmed. Numerical cells are replaced
as a whole; text cells retain unselected text. Statistics identify manual additions.

Manual amounts use the existing source validation, overlap refusal, calculation
and chart preflight, and separate YAML recovery. Formula/range-owned cells cannot
be assigned; ambiguous text needs clarification. Equal amounts remain independent.
After editing a generated result, download a fresh document/key pair and keep keys
separate.

## 0.1.1 — December 8, 2026

Returning from the result to step 2 now opens the marked original in both
formats, preserving decisions. Add missed fragments of available manual types,
then regenerate and download a new document/YAML pair. Manual Excel money
assignment is not included in this fix.

## 0.1.0 — December 8, 2026

Word and Excel: selectable attributes, monetary masking and explicit review completion.

- Choose all supported types, personal data or a custom set before analysis.
  Money stays off by default. Variants reuse the original source.
- Accepted XLSX amounts export with separate recovery YAML. Supported dependent
  calculations/charts are handled reversibly; unsafe dependencies block export.
- Money cards locate exact cells/fragments and advance after a decision. Bulk
  acceptance lists every affected occurrence before confirmation.
- Acknowledging the dependency plan and choosing to generate opens step 3:
  statistics, XLSX, YAML, ZIP, print and an email draft. The user attaches the
  downloaded document and sends the email manually.
- Improved Word highlight binding/navigation and Excel key previews.
- Dictionary proposals include self-reported employee name/email and consent.
- Same-modal operator guide and release history use small consistent icons,
  responsive tables/cards and both themes, preserving unfinished review.

Limits: worksheet titles remain unchanged; no OCR/PDF/legacy Office support or
universal Excel recalculation. Statistics are not recall guarantees. Recovery
YAML contains original data and restoration patches: keep it separate.

UI history source: `front/src/shared/help/releases.ru.json`. Maintenance and
validation: [HELP_CONTENT.md](HELP_CONTENT.md), [WORKFLOW.md](WORKFLOW.md).
Technical boundaries: [XLSX_MONEY_EXPORT.md](XLSX_MONEY_EXPORT.md),
[REVIEW_TYPE_SELECTION.md](REVIEW_TYPE_SELECTION.md), [HELP_CONTENT_AUDIT.md](HELP_CONTENT_AUDIT.md).
