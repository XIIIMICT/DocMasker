# PDF masking and recovery

The authenticated PDF workflow renders the input into page rasters, runs local
Russian and English OCR and proposes sensitive areas under the selected masking
categories. Users can inspect each page, rotate it, accept or reject proposals,
draw or edit rectangles, merge intersections and explicitly confirm that they
checked for missed content. Automatic recognition is imperfect; the user must
inspect the entire scan, including regions with no proposal. Exports reject
unresolved decisions, invalid geometry, stale source/raster hashes and pages
without confirmation.

The default result is a flattened PDF built from cleaned page images. Original
text layers, attachments and other active PDF structures are not copied. This
is irreversible unless the user explicitly requests a separate pixel key. The
pixel key is bound to the exact masked PDF, its geometry and pixel hashes and
can restore the corresponding visible raster pixels. The restored document is
not the byte-identical input PDF and does not restore its original layers or
metadata. Re-saving the masked PDF can break the binding. Keep a key separate
from its document; sharing both permits recovery.

The admission ceiling is 25 MiB and 40 pages. Rendering uses 200 DPI and at
most 10 million pixels per page; the job timeout is 900 seconds, OCR per page
45 seconds, handler RSS 768 MiB and artifact size 128 MiB. Recovery has its
own bounded key, patch-count and pixel limits in `pdf_ocr/recovery.py`. Actual
resource use can reach these limits before the page or byte ceiling.

All stages run through the selected isolated handler. It has no network,
database, application credentials or shared job volume; admission probes its
actual runtime and fails closed on a mismatch. Review data and drafts are
private, owner-scoped, time-limited artifacts. Download and draft endpoints,
status and error behavior are specified in `docs/API.md`.
