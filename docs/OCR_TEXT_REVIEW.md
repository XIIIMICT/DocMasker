# OCR structure and local text review (0.5.0)

Russian operator notes: [OCR_TEXT_REVIEW.ru.md](OCR_TEXT_REVIEW.ru.md).
This feature is included in release 0.5.0; operator release notes are maintained
in the shared release-history JSON.

## Processing and isolation

The existing PDF upload, durable `review_pdf_docx`, raster preparation, OCR,
corrected-page validation and DOCX/XLSX builders remain in use. No second loader
or OCR engine is introduced. Ordinary uploaded DOCX/XLSX masking, safe monetary
export, restoration and raster-only PDF masking do not use the corrector.
In particular this change does not implement a normalized PDF entity-search
representation or transfer scan masks across PDF destinations.

`original_words` preserves the recognition result before existing bounded cell
retries; `words` contains final layout words with page-local IDs, exact text,
canonical pixel boxes/confidence and original ancestry. These snapshots are
immutable review metadata, not dictionary entries or exported document content.
Table `source_cells` records proven row/column boxes and word IDs, including
empty cells and merged anchors. Paragraphs carry their own word IDs/source box.
Words centered exactly on a separator do not have a proven neighbouring cell.
They retain their source IDs in the uncertain line fallback, with a structure
warning, instead of failing the page or being assigned across the separator.
The converter identity is `pdf-to-docx-v6` so previous failed-page results are
not reused after this boundary correction. Existing review identities remain
immutable; reanalysis starts a new result.
The existing preparation transform applies before OCR; display and source boxes
use exactly the resulting canonical raster, with CSS zoom only. Text correction
never changes coordinates. No mask geometry is derived from these XLSX hints.

Stepped headers (e.g. a merged monetary header above only columns C:F) are
validated by connected closed row spans, rather than one full-height outer
rectangle. Nonexistent cells left of the heading are recorded as `absent_cells`,
kept blank and excluded from review. Partial rules, crossing word boxes and
nonrectangular merges still fail conservatively. Unresolved blocks are visible
OCR lines with `placement_status:unresolved`, exact source words and an explicit
column-A warning. Multiple independent tables and automatic cross-page table
joining remain unsupported. Pages remain separate generic worksheets. Export
preserves text types, empty positions, leading zeros and merges; no OCR numeric
coercion or new formulas are introduced.

## Dictionary pilot and bounded helper

Both Spylls 0.1.7 and native Hunspell 1.7.3 were tried with the same unmodified
LibreOffice Russian dictionary, pinned to commit
`eff9495b70722d8e590e97b1710cfc7c00f6ce72`. Files, SHA-256 and provenance are
in `back/config/ocr/SOURCE.json`; retain `README_ru_RU.txt` (Lebedev BSD-style
license) in redistribution. Hunspell itself is LGPL/MPL; the Python port was a
comparison dependency only. Selected native Hunspell has lower measured memory
and elapsed time. Exact isolated Linux measurements and limitations are in the
private acceptance report; they are not a benchmark of French-host hardware.
No production host is used for this pilot. The static technical project terms
file is code-reviewed and never populated from documents/private exceptions.

The image installs Hunspell alongside existing Tesseract. `spelling._choices`
starts one fixed local CLI for at most 64 candidate words, uses escaped stdin
with no shell, a three-second timeout and a bounded response. No document file
or personal dictionary is written. Only the fixed project vocabulary is cached;
input words are not cached or learned. The personal dictionary is explicitly
disabled with `-p /dev/null`. On a host, install Hunspell separately;
Docker includes it. Native failures and malformed protocol responses cannot
produce a clean report. The API/event loop does not execute dictionary work.

The helper accepts at most 8,000 code points / 64 KiB, checks at most 256 tokens
and returns at most 32 issues. Partial checks explicitly set `limited`. URLs,
email, quoted sections, number/date/currency/percentage expressions, requisites
and lines with strong identifying markers are protected. Numeric/mixed tokens,
unknown all-capital and name-like words are not corrected. Protections are
conservative, not proof that all names or secrets were recognized.

One batch rule is the exact standalone lowercase OCR token
`догов0р → договор` outside protected spans. Arbitrary 0/O replacement, dictionary
similarity or OCR confidence never grants batch eligibility. General dictionary
proposals, including `Колнчество → Количество`, require individual selection.
A second finite rule applies only to a complete cell matching the estimate heading
«Наименование работ и затрат, единица измерения»: supported split/misspelled
name variants (including Latin H for Cyrillic Н) and the stray «6» after «работ» are separate exact-range repairs.
An incomplete heading, identifying context or real quantity does not qualify.
Outside this anchor, unique nearby technical terms, split-word proposals and
lowercase in-word 6/б dictionary checks are advisory only. No global digit
substitution, grammar, semantic validation, hyphen joining, LLM or network API.

## Operator state

The existing correction editor defaults to «Текст: автоматически». One menu offers
«Автоматически», «Только подсказки» and «Без проверки». In automatic mode only
server-tagged finite-rule proposals with a single replacement and a complete,
exactly bound report change ordinary text. PDF → Word uses the selected cell's
unsaved draft. PDF → Excel checks all cells of the currently displayed page in
sequential bounded batches, without selecting them one by one. Ordinary dictionary
suggestions remain advisory. This is not a universal PDF table/number correction.
Selected-cell check status and suggestion counts are visible below the field,
without opening the popover. Page bulk acceptance sits beside single acceptance;
its completion message is visible, and it does not acknowledge the whole page.
PDF → Excel's batches reuse the same protected rules without invoking Hunspell:
64 cells / 8,000 total code points / 64 KiB per request. Incomplete/oversized cells
are explicitly skipped. A stale/aborted result cannot overwrite a manual edit.
Page patches update the correction draft, invalidate acknowledgement and only the
changed cells' review status. They never accept masks. «Отменить автоисправления»
undoes exact unchanged patches of this page, including after page navigation, and
preserves later manual edits. Undo is not immediately reapplied; an explicit mode
restart allows retry. The source OCR and coordinates remain immutable.

The original source region is available on selection. A selected-cell check is debounced 400 ms and
bound to the exact draft; switching cells/text/source aborts it and guards late
responses, including equal text at another address. Dictionary requests do not
block normal cell acceptance or downstream masking.

Suggestions show the original word, proposed replacement and reason. A batch
button first lists eligible replacements for **this cell**, then puts them into
the unsaved draft only in suggestion mode. Automatic edits show an explicit unsaved
status. Cancelling restores the saved value without immediately reapplying the
same edit at that cell/text; explicitly re-enabling automatic mode permits retry.
Manual drafts and Word's per-cell automatic edits require «Принять», which
saves and advances; Excel page automation instead requires the existing whole-page
acknowledgement before conversion, without a separate acceptance of every word; «Отменить» restores the saved value. Ignoring a suggestion
does not learn a dictionary rule. Unsaved drafts still block page acknowledgement
and conversion. Original OCR remains available even after a saved correction.
Cell review/batch text edits never accept downstream sensitive-data proposals.
The resulting new DOCX/XLSX starts existing analysis with the explicitly chosen
pre-OCR profile and enters separate masking review. Normal uploaded DOCX/XLSX
still opens its type picker. Separate YAML restores the corrected new document,
not the scan.

The footer offers explicit whole-document text acceptance. Ready pages are
processed sequentially using the same bounded finite-rule endpoint, then their
text is acknowledged even if their raster was not visited. This never claims
human scan verification or accepts masks. OCR-error pages and known failed
rasters are excluded and the first remaining page opens for manual completion.
A checker failure is visible and preserves text; it does not block masking.
Unsaved edits block the action; source generations/aborts fence late responses.
Any subsequent saved edit or undo clears that page acknowledgement.

## Reproducible checks

See `tests/test_pdf_table_provenance.py`, `tests/test_ocr_spelling.py`, frontend
`ocr-spelling*.test*` and `e2e/ocr-text.smoke.spec.ts`. The existing PDF correction
and masking-profile browser tests cover download/mask/separate-YAML restoration.
`benchmarks/pdf_ocr/replay_structure.py SNAPSHOT OUTPUT_DIRECTORY` replays the
24 synthetic pages' identical OCR words/rasters, compares 192 exact monetary
cell locations/roles and checks every exported cell/type before and after.
The unchanged native monetary baseline has 272 exact amounts including controls.
Baseline snapshots and documents belong outside Git, under the local archive.
