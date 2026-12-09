# Scanned PDF to editable Word and Excel

Russian operator notes: [PDF_TO_DOCX_MVP.ru.md](PDF_TO_DOCX_MVP.ru.md).

The compact correction workspace shipped in 0.4.1 on 8 December 2026.
Initial isolated implementation baseline: `27bcaab1c9556d47f98312d10508f21e73570eaf`.
OCR is only the input stage; existing Word/Excel review owns masking and keys.
The original PDF is never modified. No cloud OCR, LLM or embedded PDF text is used.

## Recognition and corrected source

Upload a scanned PDF, inspect each canonical raster, correct its recognized
paragraph lines/table cells, and acknowledge each page. Editing clears that
page's acknowledgement. OCR failure remains visible and unchecked with an
empty editor; it requires explicit correction/acknowledgement. Intentionally
empty corrected pages also require acknowledgement. Page order is preserved.

The correction adapter reconstructs a single bounded ruled grid, including
rectangular merged headings when its separators are unambiguous. Verified cell
crops may be re-read within the original page OCR time/pixel budget when word
boxes cross separators. Remaining ambiguous or broken grids fall back to readable
lines with an explicit warning. Complex columns,
multiple independent tables, signatures/images and arbitrary Word formatting fidelity are
unsupported. Paragraphs are reconstructed as OCR lines, not semantic paragraphs.
The operator must check numbers, roles and reading order against the scan.

## Correction workspace (0.4.1)

The scan and recognized cells share the available workspace height. The compact
confirmation footer stays visible and does not take spare height from the editor.
On desktop, drag the separator to change the scan/editor width (30–70%); keyboard
Left/Right changes it by two points and Home/End selects a bound. Each pane scrolls
independently. Narrow screens switch between scan and cells without losing edits.
Only layout uses a custom separator; cards, cell actions and inputs remain the
installed HeroUI components with theme tokens.

Select a cell, choose «Заменить», edit its text and choose «Принять» or «Отменить».
The first table cell is initially selected without accepting it. Uncommitted edits
block page acknowledgement/conversion. A correction invalidates that page's prior
acknowledgement. All pages require an explicit text acknowledgement before conversion. The footer
can accept text of all ready pages, including unvisited rasters, as a distinct
operator action; it does not claim human inspection. Failed OCR and known failed
rasters remain manual-only. Editing or undo clears acknowledgement. A failed raster
load explicitly disables page acknowledgement and offers a retry; recognized text
remains editable. No disabled button silently means OCR correction was accepted.

The editor and XLSX use consecutive paragraph rows and one blank row after a table;
table cell addresses and rectangular merges match the generated workbook. Optional
`source_box` is only a raster navigation hint, never a masking/export coordinate.
The local next-build change adds per-cell `source_cells` (row/column, canonical
box, page-local word IDs), paragraph word IDs/boxes and immutable page word
snapshots before/after bounded cell retries. Selecting a cell centers its source
region even after text edits. Stepped merged headings use proven row spans;
nonexistent cells outside a stepped span remain blank, unmerged and unreviewable.
Unresolved lines remain explicitly marked as text in column A; no neighbouring
column or numeric type is guessed. Each PDF page gets its own generic worksheet;
cross-page table identity is not inferred. See [local text review](OCR_TEXT_REVIEW.md).
Fallback text remains correctable in individual rows; it does not claim that an
unresolved table structure was recovered.

After explicit cell acceptance, select and center the next unreviewed cell in
reading order, wrapping to earlier pending cells. Equal text remains independent
by page/block/row/column. Covered merged cells are excluded. «Принять все на
странице» marks only the current page's cells; it is disabled during an unsaved
edit and never checks the whole-page acknowledgement or accepts masking proposals.
Progress survives page/output navigation within the same draft and is cleared by
a new source or analysis. It stays in browser component state, never in keys or
the exported document.

`corrected_pages` validates the same source SHA, analysis identity, ordered
complete page/raster identities, explicit acknowledgements and bounded blocks
for both builders. Outputs become new immutable sources for the existing
format-specific review. YAML restores recognized and corrected text in those
new documents, not the original PDF scan or pixel-exact layout.

## Durable ownership and limits

POST always stages input in the existing jobs spool and enqueues
`review_pdf_docx`. Migration `0006_pdf_docx_review_job` follows the parent's
`0005_pdf_ocr_review_job`. Both `review_pdf` and `review_pdf_docx` use the same
PostgreSQL advisory admission lock and combined active-kind count; identical
active fingerprints attach as usual. Staging, queued, running and cancelling
jobs share the one-PDF budget across processes. Both native runners use the
same spool-parent `.pdf-processing.lock`.

The normal worker invokes `pdf_to_docx.jobs.execute`: bounded native process,
page progress, cancellation/lease checkpoints and immutable result entries.
Existing worker heartbeat, fencing, retry classification, terminal TTL and
artifact sweep apply. There is no independent scheduler, session TTL, running
marker, GC or `PDF_TO_DOCX_SPOOL`. Recognition does not duplicate detection:
shared `raster.prepare`, `tesseract.recognize` and `money.rows` produce editable
blocks; the parent owns PDF entity detectors.

Shared hard limits remain 25 MiB streamed input, 40 pages, 200 DPI, 10 million
pixels/page, 900 seconds (15 minutes) and 768 MiB measured native processing tree. Review
correction requests are at most 2 MiB; immutable review metadata with word
provenance is bounded at 16 MiB. The frontend exports only corrected block values
and page identities, without echoing word/geometry snapshots. Result entries
total at most 128 MiB.
No input, source filename, corrected values or keys enter DB rows or logs.
Native stdout/stderr is discarded. Error responses use the existing safe
Russian envelope and request ID.

Before corrected export, only a succeeded, unexpired `review_pdf_docx` result
is eligible. Validate the flat ZIP inventory, duplicate names, entry counts,
expanded sizes and exact canonical names before streaming entries into a
private temporary directory under the same jobs spool. Copy its bounded source
input there and revalidate SHA. Run native/ZIP/DB work off the event loop;
check result eligibility during/after export and remove the temporary directory.
No result archive is extracted by path or mutated in place.

## Routes and parent inclusion

Include `src.pdf_to_docx.router.router` in the parent's `api_router`, whose
prefix already supplies `/api`; converter prefix is **`/pdf-to-docx`**.
`src.pdf_to_docx.harness:app` is an optional isolated ASGI harness including
both converter and existing job routes under `/api`. No auth exemptions.

| Route | Request / response |
|---|---|
| POST `/api/pdf-to-docx` | multipart `file`; **202 JobAccepted** with existing job status/result URLs |
| GET `/api/pdf-to-docx/{job_id}` | immutable recognized metadata from the succeeded job result |
| GET `/api/pdf-to-docx/{job_id}/pages/{page}` | canonical no-store PNG from that same result |
| POST `/api/pdf-to-docx/{job_id}/docx` | corrected review JSON; no-store `recognized.docx` |
| POST `/api/pdf-to-docx/{job_id}/xlsx` | same corrected JSON; ZIP containing `recognized.xlsx` and separate `handoff.json` |

Normal `/api/jobs/{id}` progress/cancel/terminal-TTL/result URLs remain unchanged.
The component reuses `waitForJobCompletion`, fetches metadata/images on demand,
and requests cancellation using `cancelJob`. Aborting browser polling alone
does not pretend to kill native work. Cancellation UI says it was requested.

Review JSON carries immutable `analysis_id`, `source_sha256`, and ordered
`pages` with `page`, `raster_sha256`, `status`, warnings and editable blocks.
Each corrected page requires `checked:true`. Blocks are `{kind:paragraph,text}`
or `{kind:table,rows:string[][]}`. Cells/paragraphs remain strings.

## Component and full format review

`PdfToDocxWorkspace` from
`@/features/pdf-to-docx/pdf-to-docx-workspace` accepts:

```tsx
<PdfToDocxWorkspace
    file={sourcePdf}
    destination="docx" // optional; "xlsx" uses the SAME recognized draft/job
    onConvertedFile={(file, context?) => openExistingFormatReview(file, context)}
    onChooseAnotherFile={() => showPdfPicker()}
/>
```

`onConvertedFile(File, PdfImportContext?)` may return `void | Promise<void>`;
existing one-argument DOCX callbacks remain compatible. DOCX remains default.
Keep the component mounted while only switching destinations to preserve edits.
Replacing the source clears the draft and guards late responses. A newly
corrected output must invalidate downstream proposals/results. The common hub
hands the generated File to `importMaskingFile`, which replaces only the masking
source and preserves the demasking draft even if conversion finishes after a
mode change. The standalone `/pdf-to-docx` page downloads
outputs for local verification; the parent owns the common PDF hub/navigation.

Handoff reuses the full pre-OCR profile (organization, person, SNILS, passport,
banking, phone, email, link, address and optional amount) and automatically starts
existing format analysis, without opening a second picker. Findings remain pending. Preserve
format-specific review, DOCX/XLSX plus separate YAML, ZIP, statistics, print
and email draft. The operator attaches downloaded files manually; no automatic
email sending or attachment claim is introduced.

## Separate XLSX builder and pending monetary hints

`xlsx.py` builds generic `Страница N` sheets from the exact same corrected
blocks, with table cells in physical order and paragraph lines in column A.
Every value is explicit text with `@` format, preserving leading zeros, long
identifiers, separators and strings starting with `=`. No formulas, numeric
locale/scale guesses, macros or external links are created. Cells exceeding
Excel's 32,767-character bound are refused rather than silently truncated.

Existing XLSX monetary detection skips pure numeric **text** `1250`, even under
`Цена, руб.`. This adapter does not alter that detector. Instead, the separate
outer `handoff.json` provides **pending-only** import hints validated by existing
`manual_money_candidate` against the exact generated XLSX bytes. Hints cover
only plain integers of up to 15 digits, without leading zeros, in simple table
columns whose first heading exactly matches normalized `Цена, руб.`,
`Стоимость, руб.`, `Сумма, руб.`, `Итого, руб.` or `НДС, руб.`.
Quantities, identifiers, scaled headings, locale-ambiguous numbers and all other
headers are excluded. At most 1,000 hints, matching the existing manual range
limit; excessive hints refuse export, never silently drop candidates.

`PdfImportContext` contains `version:1`, generated-file `source_sha256`,
`money_review:{source_sha256,manual,decisions}`, and canonical `candidates`
with informational `pdf_import_header`. All decisions are `pending` and
repeated equal values have independent IDs. No keys/restoration information is
embedded in the XLSX. The component verifies the SHA of actual extracted XLSX
bytes before delivering File + optional context.

The parent seeds these manual ranges/candidate IDs into **only the
PDF-imported** Excel monetary review when the operator selects amounts,
merging with ordinary detected candidates and resetting decisions to pending.
Do not pass a hints-only decision set directly to final export if automatic
money candidates also exist: the existing validator requires the complete set.
When amounts are disabled, keep hints inactive. File/type changes must invalidate
or revalidate the context. Every decision is explicit; pending export is rejected.
Unsupported prices require manual assignment; no automatic-format parity is claimed.

## Validation and local operation

Synthetic tests: `test_pdf_to_docx.py`, `test_pdf_to_docx_jobs.py` (disposable
PostgreSQL), `test_pdf_to_xlsx.py`, existing job/Word/XLSX review regressions.
The XLSX handoff regression proves price1250 vs quantity20, pending refusal,
explicit acceptance, actual masking and separate-YAML restoration preserving
the original text types. Browser smoke uses real durable API/worker/Tesseract
for DOCX and XLSX, and a mocked job response only for the cancellation UI test.

Use separate loopback ports/spool and disposable DB only. Never change shared
Docker services or root `.env` for isolated acceptance runs. Deployment follows
the repository release process and requires maintainer authorization.
Earlier standalone evidence and new durable checks are retained in the external
handoff report; unchanged shared OCR/job prerequisites are separated from the
converter task and small parent integration patch.
