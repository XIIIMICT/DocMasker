# Help content: implementation evidence

The operator copy is in `front/src/shared/help/guide.ru.json`. This audit checks
actual configuration/handlers and tests rather than README claims. All examples
and browser fixtures are synthetic. It is not evidence that a local build has
been published; `releases.ru.json` deliberately has no public version/date yet.

| Operator-facing assertion | Implementation evidence | Verification |
|---|---|---|
| Current ten types, format-specific supported/default sets; money off in UI | `back/config/masking/{labels,review_types}.yaml`, `masking/review_types.py`, `review-type-picker.tsx` | `test_review_types.py`, `review-selection.test.ts`, attribute-selection browser suite |
| Organizations use forms/rules/dictionary, dictionary match is not confidence | `rule_based.py::_find_organizations`, `_find_always_masked`, `_mark_dictionary_matches`; config exceptions | Detector/backend suite; source review of organization-card UI |
| FIO is not strictly three words; Excel FIO fields can include the whole value | `rule_based.py::_find_persons`, `detect_field`; `xlsx_service.py::_COLUMN_HEADERS`, `_cell_matches` | Detector/XLSX tests in full backend suite |
| Address markers/components and bounded ranges | `rule_based.py::_find_addresses`, `_address_value_end` | `test_rule_based.py`, Word money/selection browser regressions |
| SNILS format versus independent control number; invalid checksum retained | `_SNILS_RE`, `_find_snils`, `snils_checksum_is_valid`; `_integer_cell_text` | SNILS/backend tests; guide distinguishes checksum from issuance |
| Passport 4+6, supported labelled separators, no checksum; context hint | `_PASSPORT_RE`, `_find_passports_ru`, `passport_context_found` | Passport/backend tests; actual card fields |
| Phone/email/link rules do not verify accounts or fetch destinations | `_find_phones`, `_find_emails`, `_find_links`; numeric column context | Source audit and backend detector tests |
| Bank details require signature/length; Excel INN context | `_BANK_DETAILS_PATTERNS`, `_find_bank_details`, `detect_field`, `_COLUMN_HEADERS` | Backend bank/XLSX tests; no Luhn/INN validation promise |
| Currency/text/table/format money candidates; dates, IDs and percent rate counterexamples | `money.py::detect_money`, `xlsx_money.py::review_money`, number-format parser | Word/Excel money tests, full-cycle fixtures |
| Formula observations, range ownership/cache distinction, unknown scale remains unknown | `xlsx_money.py`, `xlsx_money.py::{_format,_raw_cells}` | Array/dataTable/cache/scale regressions in backend suite; no Excel engine claim |
| DOCX review/export preserves source paragraph ranges, not first textual match | `ooxml/package.py::{review_package,apply_review_package}`, `docx-coordinates.ts`, `docx-viewer.tsx` | Unicode/style/manual-range/browser export regressions, header/duplicate occurrence test |
| XLSX review/search locations and manual range/axis types; no tab-name masking | `xlsx_service.py::{review_xlsx_in_memory,search_xlsx_review_in_memory}`, `_assignments_by_sheet`; active-type UI | Original XLSX browser suite and current selection tests; sheet-name limitation explicit |
| Search is case-insensitive; a manual range edit is not acceptance | DOCX/XLSX workspace and workflow handlers, source-bound search functions | Existing Word/Excel browser manual-edit and search tests |
| Amount decisions independent; ordinary same-text/type decisions may group | `use-masker-workflow.ts::onReviewDecision`, XLSX `decide`, money decision map | Money-independence and grouped-XLSX browser tests |
| Type changes clear decisions; another variant uses original; expiry requires upload | `onReviewTypesChange`, XLSX `changeTypes`, original review session, `variant_keys.py` | `test_review_types.py`, attribute-selection delayed-response/two-download browser scenarios |
| Dictionary proposal path, organization-only, required sender fields, policies/consent | `exception-request-action.tsx`, `/api/exceptions/proposals/route.ts`, `exception-sender.ts` | Separate sender-field unit + mocked browser success/failure tests; this help task leaves those files unchanged |
| Proposal sends form fields, not file/context; configured channels; no status queue/config CRUD | `admin-notifications.ts::sendExceptionProposal`, `admin-email.ts::sendExceptionProposalEmail`, route | Source audit; mocked delivery only, no real admin message was sent |
| Exact proposal success/failure messages and cooldown | Shared form response handling and proposal route's stable messages | Sender UI tests; guide quotes existing labels/messages, not invented status tracking |
| Document/YAML/ZIP download choices; plain document for recipients | `review-result-actions.tsx`, archive helpers, source-bound apply services | Existing download/recovery browser suites; exact YAML warnings in help unit tests |
| Prepare email opens mailto draft and downloads result; attachment is manual | `review-email.ts::openReviewEmail`, Word `onReviewEmail`, XLSX `emailResult` | Source handler audit; existing XLSX print/email browser scenario; help does not claim delivery |
| Printing requires ready result tab, screen-only highlighting excluded | Result actions, print helpers and viewer-only marks | Existing Word/Excel print/download checks; no new printing mechanism |
| Supported dependent totals/charts rebuilt; unsafe dependencies block | `xlsx_money_export.py`, `xlsx_money_package.py`, `xlsx_money_formulas.py` | Cached-summary/100-row full-cycle tests, byte-preservation check against help baseline |
| Recovery requires own untouched download/YAML; chart undo patch can contain original values/labels | `variant_keys.py`, `xlsx_money_package.py::restore_money_package`, services | Matching/foreign key tests, browser recovery and prior chart/caches acceptance; this task changes no exporter |
| No PDF/scans/OCR/old Excel/macro promise; DOCX binary parts refused, XLSX money objects conservative | Accepted extension list, upload validators, OPC inventory and money package guards | Backend format/package tests and source audit |
| Statistics are processed occurrences, not guaranteed recall | Review quality/stats components, export manifest fields | Existing stats tests/source review; guide never converts counts to accuracy |
| Help tabs/Back/dismissal preserve pending review and current keys | Only local state in `WelcomeGuide`; `HelpCenter` receives no document/workflow mutators | Real Word/Excel browser checks of pending/accepted counts, step and identical key preview |
| Keyboard/Escape/focus and phone light/dark | HeroUI Modal/Tabs, scoped focus restoration, table/card responsive layout | `help-center.smoke.spec.ts`, existing welcome browser tests |
| Release uniqueness/order/internal exception and data-only insertion | `release-history.ts`, separate JSON | Unit tests plus watched local synthetic data-file insertion, restored in finally |

## Boundaries

No real proposal delivery, production rollout or remote version verification was
performed by this help task. Full backend tests use isolated PostgreSQL/Valkey
and synthetic examples. Browser checks use Chromium at the local temporary
entry; they are not a new Microsoft Excel recalculation test. Existing exporter
modules and proposal transports are unchanged relative to the help baseline.

Sender name/email was a separately requested preceding change; its scoped diff
is kept apart from this help task. The help content describes that current form.


## Release 0.5.0: OCR correction

The guide's `ocr-text` section is backed by `pdf-to-docx-workspace.tsx`,
`ocr-page-editor.tsx`, `ocr-auto-page.ts` and the existing spelling router.
`e2e/ocr-text.smoke.spec.ts` verifies default modes, all-page independent cell
patches, protected numbers, undo, actual DOCX/XLSX generation and source geometry.
`test_ocr_spelling.py` verifies protected spans and bounded obvious-only batches.
No claim is made that spelling proves table structure or scans every hidden part.
