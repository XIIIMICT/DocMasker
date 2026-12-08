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

Run the converter, converter-jobs and XLSX-builder tests, existing job/Word
regressions, Ruff and ty. Job integration uses a disposable PostgreSQL only.
Acceptance artifacts belong outside Git.
