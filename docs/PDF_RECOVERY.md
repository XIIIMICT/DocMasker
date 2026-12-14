# Opt-in scanned PDF pixel recovery

Local integration, not a published release. The existing raster PDF export is
irreversible by default and produces no YAML. Before export an operator may
explicitly choose «PDF с ключами восстановления». This reuses the same upload,
canonical OCR/review pages, complete decisions, manual page acknowledgements and
covering-mask ownership validator. Mode changes invalidate result/keys while
retaining decisions. Text correction never accepts a mask; pending/conflicting
or unchecked reviews remain blocked.

Recovery restores exact RGB pixels of canonical prepared rasters, not original
PDF bytes, vectors, OCR text, scan encoding, color lost during preparation,
metadata, attachments or signatures. Both exports contain fresh lossless masked
rasters only. No original PDF objects or recovery payload are copied into PDF.
YAML contains cropped secrets and is as sensitive as originals: keep it separate.
SHA-256 matches the exact counterpart PDF; it is neither encryption nor source
or key authentication. A party able to replace keys can replace their contents.

## Version 1 key envelope and geometry

PDF uses an independent strict JSON subset of YAML 1.2, never Office sections.
Exactly these envelope fields are accepted: `format` =
`kashtanka-pdf-pixel-patches`, integer `version` = 1, `masked_sha256`,
`pages: [[width,height],...]`, `patches: [{page,box,png},...]`.
Page numbers are one-based integers; boxes are half-open integer
`[x1,y1,x2,y2]`; PNG is base64 lossless RGB without metadata. Unknown fields,
versions, duplicate mapping keys, arbitrary YAML tags/aliases and non-JSON YAML
are refused. No paths, filenames, URLs, OCR text, whole-page originals or source
PDF bytes are stored.

Capture uses the unchanged exporter floor/ceil/clamp transform. Accepted owner
regions become deterministic disjoint y bands with merged x intervals: exact
integer union, never its bounding rectangle. Explicit merged children are
captured through their accepted covering owner once. Independent overlaps and
rejected conflicts retain existing refusal; equal values elsewhere stay
independent. Only accepted masks produce patches before painting.

## Explicit bounds

| Resource | Bound |
|---|---|
| Initial PDF analysis upload | Unchanged 25 MiB, 1–40 pages, 200 DPI |
| Recovery PDF/ZIP or result archive | 128 MiB counted actual bytes |
| Separate YAML | 16 MiB counted actual bytes |
| Canonical page | Unchanged 10 million pixels |
| Reversible document total | 160 million canonical pixels |
| Accepted regions / emitted patches | 1000 each |
| Cropped pixels | 2 million and at most 25% of total document pixels |
| Key container openings | 10,000 |
| Native process family | Existing 900 s, 768 MiB RSS, sampled every 100 ms |
| Active PDF family jobs | One across review/conversion/reversible/restore |

Bounds refuse the whole job with Russian guidance; there is no resolution
reduction or silent fallback to irreversible export. Larger documents may be
split and reviewed again or use irreversible output. Both result files together
must fit the archive bound. ZIP inventory must be exactly flat `masked.pdf`
and `keys.yaml`; separate pair basenames are independent. Duplicate, extra,
encrypted or path-bearing entries are refused; actual inflated bytes are counted
without extracting arbitrary paths. Compression ratio alone is not a valid
bomb test for legitimate flat raster pages.

Untrusted ZIP/YAML/PDF/PNG parsing runs inside the existing monitored native
child of a durable job, with allowlisted environment and no app dotenv. SHA
matching precedes PDF parsing. The PDF must have the generated fresh
single-RGB-image-per-page structure, exact geometry and fixed drawing content.
Restoration decodes and restores one page at a time. The fresh writer keeps
bounded compressed objects and checks the final artifact before publication.
Flate output is bounded to expected RGB size with EOF/trailing-data checks;
PNG mode/dimensions/frame count/metadata are checked before loading pixels.
Page/coordinate bounds, decoded pixel totals, duplicate/overlap and black pixels
under patches are validated. No external resources are read. RSS sampling is
operational control, not an OS sandbox or protection against brief overshoot.

The Next authentication proxy buffers up to 150 MiB for a bounded 128 MiB PDF
plus 16 MiB YAML multipart envelope. This additional frontend memory is outside
the native-child RSS budget. Backend route-specific limits remain unchanged;
see [operations](OPERATIONS.md#pdf-upload-envelope) before any deployment.

## Durable API and security lifecycle

`POST /api/apply-pdf-review` preserves its synchronous PDF response when
`output_mode` is absent/`irreversible`. Explicit `reversible` checks ownership of
the successful review source, copies its immutable archive into `apply_pdf` and
returns ordinary JobAccepted (202). The child validates the complete source-bound
review before capturing/painting. Multipart `POST /api/restore-pdf` accepts file
`file` + file `keys`, or file `archive` alone, and returns JobAccepted for
`restore_pdf`. It never uses Office validators.

Existing `/api/jobs/{id}` progress/cancel/result ZIP applies. New
`GET /api/pdf-results/{id}/pdf` and `/keys` serve individual completed artifacts
with owner authorization and no-store; keys exist only for apply_pdf. A restore
result ZIP contains only restored.pdf. All routes inherit authenticated
same-origin BFF/bridge/session authorization; no public artifact URL is created.

Migration 0008_pdf_recovery_jobs follows 0007_document_ownership. New kinds share
PostgreSQL advisory admission, native spool lock, cancellation checkpoints,
fencing, private leased workspace, terminal TTL and GC. Workers publish one
complete archive only after child success and a final checkpoint; ready pair
or restored output is exposed only through fenced succeeded state. Failure,
cancellation or stale lease exposes no partial pair/restored artifact. Keys,
images, OCR and submitted values never enter DB statuses, metrics or logs.

Validation: test_pdf_recovery.py covers three-page rotated synthetic source,
independent duplicates, intersecting merged children, manual no-OCR page,
old OCR/attachment/metadata sentinels, exact masked/control/restored RGB and
unchanged exporter parity. test_pdf_recovery_jobs.py uses real monitored jobs,
ZIP/foreign-key refusal, cancellation and cleanup. test_security_access.py adds
two-user key/PDF/restore routes, unpublished results and expired sessions.
Browser evidence must inspect actual downloads; component-only restore checks
do not establish common parent upload integration. Exact commands/results live
in the task's external report. No password UX or second storage is added.
