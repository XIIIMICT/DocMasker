# Performance, limits and benchmarks

Reproducible measurements live in `back/benchmarks/` (see its `README.md`);
this document owns the interpretation, the resource limits and the remaining
hotspots. Run the probes **before and after** any performance-touching change
and record the numbers here or in `docs/PRODUCTION_READINESS.md`.

All benchmark inputs are synthetic Russian texts with PII-shaped patterns (no
real data, no network). Baseline recorded 2026-11-22 on Windows / Docker
Desktop 29.8.2, container `python:3.15-alpine`, CPython 3.15.2.

## Reproduce

From the repo root (host toolchain: `uv run --directory back …`):

```sh
uv run --directory back python -m benchmarks.text_mask
uv run --directory back python -m benchmarks.docx_mask
# server probes need a running backend:
uv run --directory back granian --interface asgi src.main:app --host 127.0.0.1 --port 18009 &
uv run --directory back python -m benchmarks.server_probes
```

Or against the production image (see `back/benchmarks/README.md` for the exact
`docker run` command).

## Recorded baseline (stage 1, before the fixes)

### Text — `benchmarks.text_mask` (container)

| Input | Size | Entities | Detect | Rewrite | Peak RSS |
|---|---|---|---|---|---|
| small (10 sentences) | 4 KB | 52 | 544 ms | 0.1 ms | 177 MB |
| medium (1,000 sentences) | 360 KB | 5,326 | **92.8 s** | 2.0 s | **7.3 GB → OOM-killed** |

Super-linear: 36 KB ≈ 5.4 s, 360 KB ≈ 92.8 s. cProfile on 36 KB: **91% of
detect** is natasha/yargy `AddrExtractor` chart parsing (`predict` 845K calls,
2.1M parser states). The address extractor is applied to the **whole text** with
no windowing; the person extractor is comparatively cheap (1.3 s / 36 KB).

### DOCX — `benchmarks.docx_mask` (container)

Detection runs per paragraph, so memory stays flat — but natasha's fixed
per-paragraph cost dominates:

| Document | Size | Entities | Mask | Unmask | Peak RSS |
|---|---|---|---|---|---|
| 100 paragraphs | 37 KB | 28 | 1.8 s | 36 ms | 168 MB |
| 1,000 paragraphs (many PII-free) | 44 KB | 39 | 20.1 s | 215 ms | 180 MB |
| 5,000 paragraphs | 77 KB | 55 | **115 s** | 997 ms | 193 MB |
| 200 paragraphs + 200×2 nested table | 41 KB | 57 | 10.5 s | 152 ms | 202 MB |

### Server probes (stage-1 context, now fixed)

- `/api/mask` with 36 KB text: 5.4 s wall; concurrent `/health` p95 jumped
  from 2–3 ms to **5,353 ms** — the async endpoint blocked the event loop with
  the synchronous masker (F-01).
- `X-Unused-Keys` percent-encoded JSON: 28 KB @ 100 values, 285 KB @ 1,000,
  1.4 MB @ 5,000 — header-based metadata does not scale and leaks PII (F-05).
- Garbage / non-DOCX ZIP uploads → HTTP 500; no size limits (F-04).

## What was fixed (stages 2–4)

| Finding | Fix | Status |
|---|---|---|
| F-01 event loop blocked | `masking/executor.py::run_cpu` offloads natasha/python-docx/ZIP to a bounded `ThreadPoolExecutor` (`JOBS_CONCURRENCY * 2` slots, semaphore per event loop, overflow → 429); `/health` stays responsive | done |
| F-02 detect() super-linear on large texts | **Phase 7 fixed algorithmically**: bounded overlapping windows with absolute offsets and boundary dedupe (`masking/windowed.py`), candidate-limited `AddrExtractor` (address markers only), DOCX prefilter and thread-local masker. 360 KB: 211.7 s / ~10 GB → 28.3 s / 144 MB; DOCX 5,000 paragraphs: 115 s → 7.4 s (before/after above) | done |
| F-03 DOCX cross-paragraph dedupe undercount | dedupe removed; 5,000 identical occurrences report 5,000 | done |
| F-04 upload validation | `docx_validation.py`: OPC/ZIP structure, entry count, uncompressed size, compression ratio, encryption → 413/415 with Russian details; text/keys char limits | done |
| F-05 unused keys in header | restore ZIP manifest `{"unused_keys": [...]}` in the body | done |
| F-07 multiple full copies in memory / repeated uploads | proxy responses streamed (`new Response(response.body)`, no `arrayBuffer`), job inputs/results and interactive review sources spooled to private files; review uploads once per session and reuses the opaque ID for search, previews, selection, and export; **OOXML transforms still require bounded in-memory source bytes** | partial |
| F-08 long work over one HTTP request | durable job API + worker, threshold → 202, bounded per-route timeouts, UI polling with backoff; global `0`/`0` undici timeouts and `maxDuration = 3600` removed | done |
| F-09 raw PII in JSON | `stats` is aggregate-only (`total`, `occurrences_by_label`, `unique_by_label`) | done |

Re-run the probes after touching any of these paths — the numbers above are the
*before* baseline, not current throughput. The deferred list in `TODO.md`
tracks re-measurement.

## Resource limits (`.env`, single source)

| Variable | Default | Effect |
|---|---|---|
| `UPLOAD_MAX_MB` | 25 | max `.docx` upload (OPC/ZIP validation layered on top) |
| `MAX_TEXT_CHARS` | 200000 | text in JSON requests → 413 |
| `MAX_KEYS_CHARS` | 1000000 | keys YAML in requests → 413 |
| `SYNC_MAX_TEXT_CHARS` | 20000 | text above this → `202 + JobAccepted` |
| `SYNC_MAX_DOCX_BYTES` | 1048576 | DOCX bytes above this → job |
| `SYNC_MAX_DOCX_PARAGRAPHS` | 200 | paragraph estimate above this → job |
| `JOBS_MAX_ACTIVE` | 16 | bounded queue → 429 |
| `JOBS_CONCURRENCY` | 2 | worker warm threads / sync executor slots (`×2`) |
| `JOBS_MAX_ATTEMPTS` | 3 | retries with backoff |
| `JOBS_LEASE_SECONDS` | 30 | claim lease / heartbeat |
| `JOBS_POLL_SECONDS` | 1 | worker poll interval |
| `JOBS_TTL_SECONDS` | 3600 | result expiry / sweep |

Interactive DOCX/XLSX review sessions use the private jobs volume and expire
after `JOBS_TTL_SECONDS` without activity. Each action refreshes that idle TTL.
Repeated review calls no longer transmit the complete workbook/document over
the frontend proxy; processing still reads the source bytes for OOXML/openpyxl
operations, so the existing upload size and uncompressed-package limits remain
necessary.

The thresholds come from the stage-1 measurements and are deliberately
conservative: they keep small inputs on the synchronous path and move large
ones to the worker. They are **estimates**, to be re-anchored by benchmarks
(ADR-0002). `front/src/instrumentation.ts` sets `headersTimeout: 60_000` /
`bodyTimeout: 600_000`; `shared/api/proxy.ts` uses `AbortSignal.timeout` — 15 s
for JSON/job polling, 10 min for the synchronous file endpoints. Long work
never depends on a held-open connection.

### Phase 7 — after (2026-11-24, host toolchain)

`benchmarks/profile_detection.py --size N` (one process per size, so peak RSS
reflects the real `detect()` pipeline; raw extractor diagnostics moved behind
`--raw`). Same synthetic generator and fixed seed as the baseline:

| Input | Detect (before → after) | Peak RSS (before → after) | Entities |
|---|---|---|---|
| ~4 KB | 739 ms → **188 ms** | 231 MB → **131 MB** | 88 |
| ~36 KB | 9.9 s → **2.0 s** | 1325 MB → **139 MB** | 803 |
| ~360 KB | 211.7 s → **28.3 s** | ~10 GB → **144 MB** | 7960 |

The ~4.6–7.5× speedup and flat ~144 MB RSS come from three changes:
1. `masking/windowed.py` splits long text into overlapping structural windows
   (8 KB min / 4096 chars / 512 overlap), re-bases spans to absolute offsets,
   never cuts through a token and deduplicates boundary spans deterministically
   (§9.1). `checkpoint` runs between windows.
2. `_find_addresses` feeds `AddrExtractor` only sentence-sized ranges carrying
   an anchored address marker (abbreviations/postcode/`адрес:`), instead of
   the whole document. Abbreviation dots are not treated as sentence ends.
3. DOCX OOXML containers use `detect(text, prefilter=True)`: detectors whose
   cheap precondition cannot match are skipped; `always_mask` still runs over
   the full text. `get_masker()` is thread-local (natasha extractors are not
   proven thread-safe); each thread pays ~110 MB once — keep
   `JOBS_CONCURRENCY` conservative.

`benchmarks.docx_mask` (after):

| Document | Mask (before → after) | Unmask (before → after) | Peak RSS |
|---|---|---|---|
| 100 paragraphs | 1.8 s → **207 ms** | 36 ms → **24 ms** | 142 MB |
| 1,000 paragraphs | 20.1 s → **1.13 s** | 215 ms → **53 ms** | 147 MB |
| 5,000 paragraphs | 115 s → **7.4 s** | 997 ms → **209 ms** | 165 MB |
| 200 + nested table | 10.5 s → **842 ms** | 152 ms → **59 ms** | 165 MB |

Baseline entity counts differ because stage 2 fixed the cross-paragraph
dedupe undercount; the wall-time comparison is still valid (same input shapes).

## Interactive Excel review (2026-12-04)

Reproduce with `uv run --directory back python -m benchmarks.xlsx_review --rows 1000`.
This uses synthetic rows, the real detector and `openpyxl`, with one warm
masker; no network calls or real documents. The uncached mode disables only
the metadata cache to reproduce repeated detection before this optimization.

| 1,000 rows / 2,000 proposals, local macOS Python 3.15 | Time |
|---|---:|
| Initial detection | 10,010 ms |
| Repeated masked preview without detection reuse | 10,336 ms |
| Same preview with source-bound detection reuse | 32 ms |
| Assign a new column type using original automatic detections | 26 ms |

Local HTTP measurements on 100 rows / 200 proposals: masked preview 1.413 s
before → 0.013 s after; marker/key metadata 1.410 s → 0.014 s. These numbers
exclude browser painting, WAN upload time and final export; they are not a
guarantee for every workbook. Final export deliberately re-detects and can take
longer than preview.

Long interactive Excel proposal scans use the durable `review_xlsx` job path.
The UI shows an indeterminate bar while openpyxl loads the workbook, then the
backend reports progress from processed worksheet rows. The number indicates
work completed within that scan, not elapsed time or a guaranteed remaining
duration. Proposal metadata assembly and job-result publication follow the row
scan before the UI opens step 2.

Large DOCX proposal scans use the existing `review_docx` job path. The Word UI
shows an indeterminate indicator during request, validation and job startup,
then reports progress through main-document paragraphs. Result assembly and
publication complete before step 2 opens. This percentage measures work done,
not elapsed time or remaining duration; smaller DOCX files retain the
synchronous path and show an indeterminate indicator only while the request is
running.

The process-local cache holds up to eight serialized proposal snapshots and
8 MiB total, expiring after five minutes on the next cache access. Keys are
process-random HMACs bound to source bytes, rules, enabled labels and ordered
manual assignments. It stores no workbook, filename or exported artifact and
never logs its keys or values. New manual assignments reuse the cached original
automatic spans; decision/overlap validation still runs, and final export
bypasses the cache entirely.

Durable result-cache keys also include an engine compatibility version. Bump it
when review-result metadata changes, including proposal annotations such as
`dictionary_match`, so cached results created by older code cannot hide the
current annotations.

The browser no longer requests an original workbook copy on each decision.
It paints review borders from the viewer's exact cell geometry and navigates
directly to sheet/cell coordinates instead of running whole-workbook searches.
The result preview cache ignores pending → accepted transitions because their
provisional replacements are identical. Rejection, edited ranges and changed
assignments request one masked workbook; marker/YAML metadata loads only for
the keys tab. DOCX likewise keeps its existing provisional result when a
pending fragment is accepted. Browser regression tests assert that acceptance
does not reload the canvas or issue a preview request, while rejection updates
actual displayed values.

## Detector startup warm-up

API startup initializes the detector in each bounded CPU-pool thread before
the server starts accepting requests. The worker does the same for its job
threads. Each thread runs a fixed synthetic sample through the detector, so
the warm-up never reads or logs uploaded content. A barrier makes the
executor start every configured worker thread rather than repeatedly using
one thread. Startup logs record only thread count and elapsed milliseconds.

This moves Natasha construction and first-use setup off the first document
request; it does not skip document detection or make a large workbook scan
instant. In one local synthetic run (100 rows / 200 proposals, review cache
disabled), startup warmed four API threads in 168 ms. A cold first review took
693 ms and a review on a warmed thread took 587 ms. These single-run timings
are environment-specific. API and worker together hold one 110–170 MB
thread-local detector per configured pool thread (six at the default
concurrency), so startup RSS increases by roughly 660 MB–1 GB; check host
memory before increasing `JOBS_CONCURRENCY`.

## Remaining hotspots (deferred, see `TODO.md`)

- **F-02** — **closed in Phase 7** (windowing + candidate-limited
  `AddrExtractor` + prefilter); see the before/after table above.
- **F-07** obsolete: Phase 5 replaced python-docx DOM traversal with the OPC
  transformer; the remaining part-level DOM cost is documented in
  `docs/DOCX_SUPPORT.md`.
- **7.2** `_suspicious_positions` is now a bounded `lru_cache(256)`; remaining
  `SequenceMatcher` / repeated morphology cost on large texts is unmeasured.
- **7.3** accuracy corpus: versioned precision/recall/F1 per label, false
  positives/negatives. `score = 1.0` is a constant, **not** a confidence — the
  span-overlap policy uses it only as a tiebreaker (see `back/AGENTS.md`).
- **12.2** stress tests: worker crash/restart, queue full, disk full, request
  cancellation, "almost no PII" documents, 1/2/4/N concurrent jobs.
- **6.1** multi-instance scaling (Postgres/Redis + private object storage) —
  needs an ADR; PostgreSQL coordinates workers but the artifact spool is
  single-host by decision (ADR-0003).

## Capacity facts worth keeping

- natasha's `MorphVocab` + extractors cost ~110–170 MB of in-memory dictionary
  per instance and are not proven thread-safe. Since Phase 7 `get_masker()`
  returns **one masker per thread** (`threading.local()`), not one process-wide
  `@cache` instance; the sync CPU pool and worker use their own. Keep
  `JOBS_CONCURRENCY` conservative and measure peak RSS when changing it.
  Never construct a `RuleBasedMasker` per request.
- DOCX masking is two-pass over all paragraphs (document-wide numbering), so a
  5,000-paragraph document is ~2 min of CPU — exactly the case the job path
  exists for.
- A `.txt` never reaches the backend: the front reads it into the input text
  client-side, so text-mode limits are pure `MAX_TEXT_CHARS` / threshold math.

## Word review critical path (2026-12-09)

Initial marked-source review no longer waits for provisional DOCX export, key
construction, ZIP transfer/unpacking or result rendering. Those remain explicit
result/key-tab work, or the final export after decisions. This removes a whole
`/api/apply-review` request from the initial path, rather than retrying it or
weakening validation. Rendering readiness is bound to the actual displayed
source Blob and structural markers.

A controlled browser regression holds result construction indefinitely: before
the change acceptance remains disabled past the 5 s expectation; after the
change no result request occurs before review. On the synthetic one-page
fixture the local upload/profile-to-ready interval was 381 ms (one warm run;
not a general latency guarantee). A separate held source reader keeps acceptance
disabled until rendering completes, then the first click accepts. Deferred
source generations cannot overwrite a replacement document.

Reproduce with `front/e2e/docx-preview.smoke.spec.ts`; outputs include
`review-ready.json`. Full export and separate-key restoration are still checked
by the Word/Excel profile and money browser regressions.

## Office upload burst (2026-12-16, local profile stand)

The Docker Desktop VM had 10 CPUs and 7.75 GiB of RAM. Each Office parser
container was capped at one CPU. The test sent one upload from each of 30
independent temporary sessions through the local web proxy, with ten sessions
per profile and 15 uploads of each format. The Word fixture used 160 sections
separated by page breaks, 20 tables and about 635,000 characters. The Excel
fixture had 9,840 populated cells on four worksheets, including formulas.

The initial burst returned 26 admissions and four queue-full responses.
Retrying those four reached 30 admissions. All 30 documents were ready for
review in 139.9 seconds. The shared and enhanced lanes ran one Office task
each at the same time. Median Office job time was 6.62 seconds for Word and
6.09 seconds for Excel. The spool grew by about 99 MiB through review.
Times exclude manual review, confirmation and export. The stand retained the
default limit of 16 active jobs per lane.

The separate 216,000-cell Excel fixture reached the server and was refused
at the Office review cell limit. Throughput figures apply to supported
workbooks. The ten enhanced jobs reached review in about 70 seconds on their
dedicated lane. That is a planning estimate for other lanes with the same
mix if they also get a dedicated processing slot. Measure the combined
Office/PDF workload and disk, CPU and memory peaks on the target host.

Three simultaneous eight-page scanned PDFs reached review in 29.6, 59.0 and
88.4 seconds through the single scheduled PDF slot. Irreversible export and
explicit reversible export passed in each profile. Recovery matched all 24
canonical raster pages pixel by pixel. A Strict ZIP containing the measured
Word and Excel fixtures was inventoried, reviewed and confirmed in 35.4
seconds. Both files recovered byte for byte from the exported package.
