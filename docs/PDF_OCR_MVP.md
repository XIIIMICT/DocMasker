# Scanned PDF attribute review — local MVP

Release: `0.4.0` (2026-12-08), experimental; introduced in `0.3.0`. Implementation baseline: `v0.2.2`,
`27bcaab1c9556d47f98312d10508f21e73570eaf`; clean starting worktree,
branch `feature/kashtanka-pdf-ocr-mvp`. Initial verification was local;
release/push/deployment were subsequently approved by the maintainer.
Existing Word/Excel recognition and export rules remain
unchanged. Operator instructions: [Russian](PDF_OCR_MVP.ru.md).

## Recognition and evaluation

Compare Tesseract 5 (`tessdata_fast`, rus+eng) with PaddleOCR mobile
(`PP-OCRv5_mobile_det`, `cyrillic_PP-OCRv5_mobile_rec`) plus
TableRecognitionPipelineV2. Its table modules include PicoDet, SLANet and
RT-DETR; the entire table pipeline must not be described as a mobile model.
Neither engine reads PDF text. Both receive the same corrected raster;
compare per-page raster SHA-256 values before reporting results.

`back/benchmarks/pdf_ocr/` contains the synthetic generator, isolated process
comparison, optional public ROI mode and three-page browser fixture generator.
Its Python 3.12 environment is intentionally separate from the Python 3.15
application; Paddle is not a runtime dependency. Only scripts and dependency
pins enter Git. Inputs, generated PDFs, PNGs, word geometry, models and detailed
results remain in a private directory outside the repository. No production
server is used for measurements. The primary set has 24 fully labelled pages,
16 estimates. Four supplied public pages are additional **partially annotated**
checks, not a fully labelled real-world accuracy corpus.

A hit requires matching location and exact decimal value. Wrong digits count
as both a digit error and a missed exact value. Role errors are scored only on
correctly matched values. Full-page false candidates are measured on the
synthetic corpus; public ROI metrics exclude unannotated areas and must be
reported separately from whole-page exploratory observations. Neither a
successful process exit nor zero candidates proves a successful scan.
Measurements include model initialization, common preprocessing, native child
processes, recognition and monetary extraction. RSS is sampled every 50 ms for
the entire processing tree. Benchmarks have a 4 GiB/20 minute kill limit.
Calibration against generated examples is not held-out accuracy.

Tesseract uses OSD with a Cyrillic 180-degree verification, contrast adjustment,
projection deskew, TSV word boxes, actual ruled-column context, bounded column
and tiny-number OCR retries. The PDF adapter reuses `masking.money.detect_money`
without changing it. It maps OCR tokens to regions; multiline amounts retain
separate per-line regions, so the union bounding rectangle is not itself a mask.
Ambiguous roles stay generic. OCR confidence is an engine signal, not a calibrated
probability; low-quality candidates carry a review warning. No LLM, external
OCR API, macro execution or external document fetch occurs in the app.

## Limits and process ownership

| Resource | Hard bound |
|---|---|
| Streamed upload | 25 MiB, counted from actual bytes |
| Pages | 1–40, PDF without password |
| Rendering | 200 DPI; at most 10,000,000 pixels before allocation and after rotation |
| Recognition | Sequential pages; Tesseract calls share a 45-second per-page OCR budget |
| Preparation | OSD <=15 s; two orientation probes <=12 s each; bounded deskew grid |
| Whole processing job / export | 900 seconds (15 minutes, maintainer-approved) |
| Processing tree RSS | 768 MiB; includes native children, sampled every100 ms |
| Active PDF analyses | One across API processes, including queued/running/cancelling |
| Native processing / export | One per shared spool, nonblocking cross-process file lock |
| Candidates | 5,000 per document; <=100 regions per decision |
| Review artifacts / PDF result | 128 MiB each |
| Export JSON | 2 MiB, streamed and counted |

Tesseract and the native runner use one OpenMP/BLAS thread to reduce contention
on the two-core pilot server. Numeric and crossing-cell retries share one
Tesseract process per bounded image-list batch. TSV `page_num` binds each word
to its own crop, including empty crop slots; the original crop scaling and
translation remain unchanged. Batches contain at most 64 images, each at most
10 million pixels and at most 40 million pixels in total. The existing per-page
deadline includes image serialization; batching never accepts a mask or merges
different locations. Full-page OCR and column selection remain unchanged.
The runtime fingerprint includes the native retry policy so an older cached
review cannot bypass the updated OCR pass, including old page-error results.

Limits are versioned in `pdf_ocr/limits.py`; they do not silently reduce DPI or
skip pages. Limits on render size/page count fail the job rather than returning
a misleading partial result. Cancellation/lease loss terminates the child process
group; the existing worker fencing prevents publication after cancellation.
The child also has a wall-clock alarm. RSS sampling is an operational limit,
not an OS sandbox or a proof that a native allocator cannot briefly overshoot.
The API/worker's existing base memory and bounded artifact copies are additional
to the measured child-tree budget. A shared private filesystem is required.

## Selected attributes

The PDF picker reuses the configured Word catalogue: people, organizations,
addresses, SNILS, Russian passports, banking details, phone numbers, email,
links and optional amounts. Amounts remain off in the default selection.
`All` chooses supported types, never decisions. OCR text blocks are bounded
by actual ruled columns; the unchanged existing text detectors return spans
which are mapped to canonical page regions. This is not a claim that scan
recognition has the same accuracy as native Word/Excel text.

Since `0.4.0`: the entity adapter respects horizontal
cell rules as well as vertical dividers. Within a cell, visual lines are
separated by U+2028 rather than an invented space. This preserves wrapped names
and addresses without allowing horizontal-only numeric identifier patterns to
join digits on separate lines: `8520` above `766200,5` is not a passport.
A passport split across visual lines is not automatically joined; use manual
review if needed. OCR geometry and faint/missing rules remain fallible.
`pdf-raster-entities-v3` invalidates cached analyses from the older layout path;
existing results require a fresh analysis. Native Word/Excel detection is
unchanged. Regression cases: `tests/test_pdf_ocr_entities.py`;
`benchmarks/pdf_ocr/row_boundaries.py` generates the synthetic browser source
for `front/e2e/pdf-row-boundaries.smoke.spec.ts`
(`PDF_OCR_ROW_BOUNDARIES_FILE`).

Changing a type or region returns that occurrence to pending and clears stale
detector metadata. Only active types can be accepted or exported. The server
binds selection to analysis identity and rejects stale sets and overlapping
accepted occurrences. Equal values remain independent. «К следующему
пересечению» cycles through the remaining intersecting pairs, highlights both
regions and centers their combined bounds on the scan, including on another
page. Navigating a conflict does not change either decision.

Manual covering regions can explicitly absorb smaller findings at the same
location. Before acceptance the UI lists every overlapping finding, including
previously rejected ones. A fully covering manual rectangle offers
«Принять общую область»; a partial intersection first offers «Объединить области»
to enlarge the pending rectangle for inspection. Drawing alone accepts nothing.
Contained findings remain in the complete decision payload as accepted with
`merged_into` pointing to the covering decision, but are represented by one
card/overlay/statistic. Editing its text/type/geometry or rejecting that decision
releases its children to pending and invalidates the result. Unrelated locations
remain independent.

The immutable page response includes original OCR words with page-local IDs,
line order and canonical boxes. A drawn area assembles one descriptive text
from all intersecting words, including words missed by the entity detector;
the operator can correct that text in the card. Text never changes mask
coordinates or becomes an output PDF text layer. Unreadable characters are not
invented. OCR tokens spanning a visible table rule are excluded from proposals
and area text. Their coordinates are returned separately as `ocr_warning_regions`
and rendered as dashed outlines. Activating the page warning centers the next
outline in reading order. The outlines are informational; the export consumes
only accepted mask regions. Those pages require manual confirmation before
export. Text wrapped inside one cell remains eligible. `pdf-raster-entities-v6`
invalidates the previous cached analysis. Reanalyze an open draft for warning
coordinates.

## Durable API

- `GET /api/pdf-review-types`: configured supported/default/personal types.
- `POST /api/review-pdf`, multipart `file`, JSON `selected_types`:
  `202 JobAccepted`. Empty, unknown and duplicate selections are rejected.
  Legacy `include_amounts` remains compatible for amount-only/manual callers.
  Original filename is not persisted. Explicit active types participate in
  the analysis/cache identity; disabling amounts does not disable other types.
- Existing `/api/jobs/{id}` progress/cancel/TTL contract is reused; kind
  `review_pdf` is introduced by migration `0005_pdf_ocr_review_job`.
- `GET /api/pdf-review/{id}`: analysis/source identity and canonical page sizes,
  raster hashes, OCR status, candidates and regions.
- `GET /api/pdf-review/{id}/pages/{page}`: immutable canonical PNG, `no-store`.
- `POST /api/apply-pdf-review`: job ID, analysis/source identities, complete
  selected types, decisions and `manual_reviewed` page numbers; returns a fresh PDF only after
  whole-request validation. Error envelope and request IDs remain standard.

These are private, same-origin authenticated BFF routes, not exemptions from
`proxy.ts`. Inputs/results live in existing opaque-ID job artifacts and expire
through the existing terminal TTL/GC; no separate database stores document text.
The cache fingerprint includes exact source, options, pipeline version, local
OCR executable and language-weight hashes. Bump `PIPELINE_VERSION` when OCR,
layout, preparation or output semantics change. The analysis ID includes the
runtime digest; an old result cannot be applied to a different source/runtime.
No content, filenames, original values or keys are logged. Native stdout/stderr
are captured/discarded, never copied into API error messages.

## Review and validation

Every occurrence has an independent ID, page, immutable raster hash and regions.
No automatic repeated-value acceptance. The marked source remains legible;
clicking a card moves to that page and centers its source region. The source
image must load before acceptance is enabled. Editing an area or drawing a
manual rectangle always creates a pending decision; acceptance is explicit.
Pointer coordinates map through the SVG bounding box into canonical pixels at
any CSS zoom. Browser Back-to-step2 preserves draft decisions; edits invalidate
an existing result.

An OCR exception, timeout or visibly nonblank unreadable page has `error`
status. Its canonical raster remains visible, and export requires explicit
manual completion of that page. `not_requested` is distinct from a successful
empty analysis. A successfully recognized page with no selected candidates
still does not guarantee absence of confidential data.

The server validates the complete candidate set and independent decisions,
source/analysis/page/raster identities, finite nonempty in-bounds regions and
explicit manual edits. Missing/pending/stale/malformed decisions reject the
whole export. Accepted regions overlapping an independently rejected occurrence
are conflicts, not permission to hide that occurrence. Manual masks may cover
other missed information, but are still explicit pixel-region decisions.
For `merged_into`, both child and owner must be accepted, on the same canonical
page; the owner is a manual single rectangle completely containing every child
region. Missing owners, cycles, nested ownership, pending/rejected children and
partial containment reject the whole export. Only validated owners are painted;
undeclared overlaps and independently rejected occurrences remain conflicts.

## Output and coverage

Output is a new PDF assembled from freshly encoded lossless RGB page images.
Accepted half-open pixel regions are painted black; unaccepted values remain
visible. Never clone original PDF pages/resources, image streams, text,
metadata, annotations or attachments. The original source bytes are unchanged.
There is no searchable text, OCR layer or embedded restoration information.
Default export is irreversible without YAML. Explicit opt-in reversible export
produces separate sensitive pixel keys; its canonical-raster-only guarantee,
versioned schema and stricter bounds live in [PDF recovery](PDF_RECOVERY.md).
Both modes deliberately lose vector quality and interactive features.

| Part / state | What happens / operator action |
|---|---|
| Visible rendered page | OCR candidates, independent region review; manually inspect all pages |
| Rotated / deskewed scan | One corrected raster shared by overlay and export |
| OCR failure | Page visible, marked unchecked; manual completion required |
| Oversized/unrenderable/encrypted PDF | Refusal, no partial PDF |
| Original hidden text / OCR layer | Not used for recognition and not copied |
| Metadata, attachments, annotations | Not copied; removal is not scanning their contents |
| Text inside scan, signatures, stamps | Visible pixels; OCR/detectors may miss them; manual masks available |
| Form fields, complex drawings / embedded objects | No semantic processing or recovery promised; only rendered visible pixels can be reviewed |
| Types outside the configured catalogue / arbitrary confidential information | Not automatically detected; inspect pages manually |

## Reproduction and acceptance

Commands and actual results are recorded in the task's external report alongside
synthetic before/after PDFs. Typical setup:

```sh
uv venv --python 3.12 /absolute/private/ocr/venv
uv pip install --python /absolute/private/ocr/venv/bin/python -r back/benchmarks/pdf_ocr/requirements.txt
PYTHONPATH=back /absolute/private/ocr/venv/bin/python back/benchmarks/pdf_ocr/generate.py /absolute/private/ocr/synthetic --font /absolute/path/to/Arial.ttf
PYTHONPATH=back /absolute/private/ocr/venv/bin/python back/benchmarks/pdf_ocr/compare.py tesseract /absolute/private/ocr
PYTHONPATH=back /absolute/private/ocr/venv/bin/python back/benchmarks/pdf_ocr/compare.py paddle /absolute/private/ocr
# Optional public ROI manifest and PDFs are supplied outside Git:
PDF_OCR_PUBLIC=1 PYTHONPATH=back /absolute/private/ocr/venv/bin/python back/benchmarks/pdf_ocr/compare.py tesseract /absolute/private/ocr
uv run --directory back pytest -q tests/test_pdf_ocr_review.py
bun run --cwd front test
```

The benchmark README documents language/model provisioning. The app Dockerfile
checks the exact language-model SHA-256 values rather than trusting a mutable
remote model silently. Starting the app still requires the existing DB stand
and explicit Alembic migration; use `just dev`, never copy files into containers.

`front/e2e/pdf-ocr.smoke.spec.ts` requires temporary local test entry and
`PDF_OCR_ACCEPTANCE_FILE`; its three-page synthetic fixture is generated by
`acceptance.py`. A private test executable injects failure for page3 only, with
no public API fault flag. Save actual downloaded PDF, canonical PNGs, decisions
and metadata outside Git, then compare decoded output pixels and PDF structure.
Restore the normal executable after the failure test. Run DOCX/XLSX browser
regressions on the normal stack. Do not call an unrun test passed.

The frontend maps the safe durable-job code `pdf_page_limit` to the explicit
page-limit explanation and a split-document suggestion, rather than a generic
retry message. This does not change admission limits or the API.
