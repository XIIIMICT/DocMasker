# Shared recovery upload

The same picker also accepts the numbered Office package described in
[Office stages](OFFICE_STAGES.md#batch-zip). It unwraps protected keys in the
browser and sends a normalized ZIP with up to 20 numbered document/YAML pairs
and no encrypted ZIP entries to `POST /api/office/restore-batch`. The
password stays in the browser. The normalized ZIP is limited to 100 MiB.
The server returns one ZIP on success or a fixed error with the affected
package entry number and cause. It never publishes individual restored
artifacts for a failed package. Legacy single-pair ZIP and PDF routing
retain their separate limits.

The returned `originals.zip` contains the restored files without another
password prompt, just as individual restoration returns an unlocked original.
It contains no YAML. The recovery result is sensitive and the download
interface identifies it as such.

Password prompts use one dialog across export and recovery. It names the
protected artifact, provides password generation and copying for export, and
shows a static shield on unlock or when reduced motion is enabled.

The common demasking file input and source pane accept one DOCX/XLSX/PDF/TXT
document plus one YAML/YML in either order, or one application download ZIP.
Manual text/YAML stays editable. Admission never starts restoration: Office/text
continues through the existing unmask path; recognized PDF pixel keys select
the parent-controlled `PdfRecovery` and its existing job route.

`features/masking/recovery-upload.ts` owns admission, not document parsing or
source/key authorization. A bounded JSON-subset PDF envelope is routed by
`format=kashtanka-pdf-pixel-patches`, version 1; full pixel validation, exact
masked-source binding and ownership remain authoritative on the PDF server.
Office mapping validation and recovery stay unchanged. Basenames never prove
identity. A DOCX/XLSX is not mistaken for an outer recovery ZIP.

Limits match the existing transport/format envelopes: Office/TXT up to 25 MiB,
Office keys up to 1 MiB, PDF or outer recovery ZIP up to 128 MiB, PDF keys up to
16 MiB. ZIP admission permits at most 8 flat members and 145 MiB total expansion:
exactly one document and one keys member, optionally `manifest.json` up to 1 MiB.
It refuses directories/paths, duplicate names, extra unsupported members,
multi-disk/ZIP64 archives, unsupported ZIP encryption or compression, overlapping
payloads, inconsistent headers, bad CRCs and dishonest expanded sizes. No
extraction to disk or generic archive browsing occurs. Streaming extraction is
paused/rejected before exceeding the prechecked member bound.

A complete pair/archive is admitted atomically after validation. A valid complete
draft survives invalid, ambiguous, oversized or incomplete replacement. Explicit
Clear permits new single-counterpart staging; an intentionally staged document
can then receive its selected keys, or vice versa. A new complete pair clears old
restoration output. Selection epochs suppress stale asynchronous reads; source/key
changes and reset invalidate old results. Separate masking/demasking drafts remain
independent. Parent-controlled PDF recovery remains mounted through presentation
changes, while hidden duplicate Office viewers must not own review refs.

Capture-phase source-pane handlers consume all selected files, including over
textarea, preview and keys view. Nested keys do not run a second drop handler.
The overlay is noninteractive. File dragover/drop defaults are prevented even
when busy/refused or outside a source pane; ordinary text dragging is untouched.
Busy operations explain that the user should wait or cancel. Only source/upload
panes admit files. The picker remains the keyboard fallback.

PDF export remains irreversible by default. Explicit reversible export restores
canonical prepared raster pixels only, never original PDF bytes/structure/color,
OCR, signatures, vectors, attachments or metadata. Pixel YAML contains hidden
images and must be kept separate. It is not encryption or source authenticity.
Arbitrary old irreversible PDFs have no compatible restoration keys. PDF-to-Office
handoff still restores corrected Office text with Office keys, not the source scan.

Tests: `recovery-upload.test.ts` exercises bounded archive/pair admission;
`recovery-workflow.test.tsx` exercises atomic drafts, staging, busy refusals and
late reads; `e2e/recovery-upload.smoke.spec.ts` uses actual product downloads and
all four pair/ZIP picker/drop recovery routes for DOCX/XLSX. PDF and secret-view
combined acceptance additionally requires the supplied PDF backend/visual snapshot.

## Shared drop-zone presentation

All production upload entries use `shared/ui/upload-dropzone.tsx`: an upload
icon, centered instruction, format/limit hint, the existing keyboard-accessible
picker button, and separate name/size rows for selected files. The layout follows
the HeroUI Drop Zone Multiple Files pattern without adding the Pro package.
Word/Excel/TXT masking still admits one document; common recovery admits its
existing pair or ZIP. The same presentation covers all three PDF destinations
and standalone PDF recovery; controlled PDF recovery does not add another input.

The empty enabled zone has a slow pulsing decorative contour. Text and controls
never pulse or move. File drag highlights the zone and source pane, with a solid
contour and release instruction; focus, busy/disabled states and selected files
stop the idle pulse. System reduced motion and `data-reduce-motion` disable its
animation. Ordinary light/dark palettes use semantic tokens; secret presentation
keeps its existing artwork and angular surfaces. Printing hides the upload UI.
Admission, limits, atomic replacement and explicit restore actions are unchanged.

## Recovery format discoverability

In demasking, the shared entry is visibly labelled `Word / Excel / PDF`.
The upload instruction names PDF and TXT as well as Office, because the single
input routes all supported recovery formats automatically; an Office-only label
must not hide the existing pixel-patch PDF recovery path. Masking keeps its
separate `Word / Excel` and `PDF` entries. Native PDF recovery still requires
the exact exported reversible PDF and its own separate pixel keys.
