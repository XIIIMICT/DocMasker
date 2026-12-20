# pdf_to_docx — parallel local conversion adapter

Read `back/AGENTS.md` first. Canonical contract and limitations:
`docs/PDF_TO_DOCX_MVP.md`. Shared `src/pdf_ocr` is an unchanged prerequisite,
not owned by this adapter. Never modify it to add another monetary detector.

Native PDF/OCR work belongs in `runner.py`'s bounded child, using the same
spool-parent `.pdf-processing.lock` as raster PDF processing. Never point the
local harness at the coordinator's spool or running stack. Corrected
DOCX is a new immutable source for existing Word review; keys restore that
Word text only. Keep failures visible and all pages explicitly unchecked.

`jobs.py` is an adapter into the existing worker, not a scheduler. Preserve
fenced progress/checkpoints and terminal TTL. Both PDF job kinds share atomic
admission and the same native lock. The router prefix excludes `/api`.
`xlsx.py` emits exact text and separate pending-only monetary hints validated
against actual workbook bytes; never autoaccept them or change legacy detectors.

`ruled_tables.py` and `refine.py` belong to this conversion adapter only. Keep
cell re-reading within the original page deadline and native limits. Preserve
the conservative line fallback when a grid cannot be proved. The editor's row
addresses must match `xlsx.py`, including paragraph/table spacing; optional
source boxes are navigation hints, never export or masking coordinates.

Run the converter, converter-jobs and XLSX-builder tests, existing job/Word
regressions, Ruff and ty. Job integration uses a disposable PostgreSQL only.
Acceptance artifacts belong outside Git.

`provenance.py` owns immutable page word IDs and cell source references. Cell
geometry comes from proven separators, including stepped header spans, never
corrected text length. Missing stepped-header cells are not merged or reviewed.
Keep the original recognition snapshot separate from cell-retry words. Local
text checking and its protections/limits are specified in `docs/OCR_TEXT_REVIEW.md`;
`spelling.py` must not learn input, change source words, or accept mask decisions.

A word centered exactly on a grid separator has no proven cell. Preserve all
source words in the uncertain line fallback rather than raising or choosing a
neighbouring cell. The boundary regression lives in `test_pdf_table_provenance.py`.

The spelling helper's bounded obvious-only cell batches reuse the same protected
finite-rule filter; no native dictionary guessing, cell acceptance or mask
acceptance belongs there. Limits and response ordering live in docs/API.md.

Keep finite whole-cell heading rules separate from advisory dictionary/split-word
proposals. Their exact protected-range contract lives in `docs/OCR_TEXT_REVIEW.md`.

Parallel operation retains physical capacity until the local PDF or spelling
guardian or monitor has reaped its descendants. Preserve both control pipes and
the filtered native environment.
See `docs/PARALLEL_PROCESSING.md` for the host boundary.
