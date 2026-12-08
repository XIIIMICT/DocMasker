# pdf-to-docx — isolated conversion panel

Read `front/AGENTS.md` and the official HeroUI reference before UI changes.
Contract: `docs/PDF_TO_DOCX_MVP.md`. Do not edit the parent masking workspace
or fork Word review logic. `onConvertedFile` receives the corrected DOCX;
the parent owns navigation into existing Word review. Keep mounted when
changing PDF destinations to preserve corrections. Editing a page clears its
acknowledgement; image loading gates acknowledgement and generation. Guard
late responses and abort fetches when the source file changes.

Use the existing `waitForJobCompletion` and job cancellation routes; no local
session polling. Optional `destination="xlsx"` shares the corrected OCR draft.
Its separate `PdfImportContext` is exact-workbook-SHA-bound and pending only;
seed it into the existing Excel monetary validator only when amounts are
selected. Preserve DOCX's one-argument callback compatibility and full type
selection. Never embed keys or context into workbook cells/metadata.
