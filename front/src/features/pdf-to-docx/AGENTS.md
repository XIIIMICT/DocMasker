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

Cell selection also centers the immutable source region on the canonical scan.
Use the source IDs/boxes from the analysis, never text matching or text length.
Spelling suggestions are advisory draft edits: preserve explicit cell acceptance,
cancel, per-page acknowledgement and downstream mask decisions. Source changes,
cell selection and text edits invalidate late checks. Keep text checking switchable
and nonblocking; see `docs/OCR_TEXT_REVIEW.md` and its Russian operator notes.
The single text-mode menu defaults to automatic draft correction of server-tagged
obvious proposals; alternatives are suggestions-only and off. Never accept cells
or masks from that effect. In PDF → Excel, `ocr-auto-page.ts` instead checks all
page cells through bounded sequential rule batches. Apply only exactly bound
patches and clear only changed review keys; manual edits abort stale batches.
Keep page patch history in the workspace so undo survives page navigation and
never overwrites later manual edits. Page acknowledgement remains explicit. Cancellation suppresses the same auto edit until an
explicit mode restart; new sources reset the mode. Keep result/status visible
without opening the suggestion popover. Page bulk acceptance belongs next to the single
accept action, remains disabled for unsaved edits, and never acknowledges the
page or accepts masks. Show completion rather than suggesting another acceptance.

`pdf-request.ts` distinguishes authentication, capacity and upstream failures.
Never collapse them into an invalid-PDF message or echo raw upstream detail.
Re-entry opens a separate same-origin tab so retry retains the in-memory file.

Whole-document text acceptance is a separate explicit operator action. Reuse
sequential bounded page checks; ready, unvisited pages may be acknowledged,
without claiming human scan inspection. Error pages and known failed rasters
remain manual-only. Never accept masking proposals. Saved edits/undo clear
acknowledgement; abort/source generations fence late document batches. The parent
starts existing format analysis with the pre-OCR profile, without a second picker.
