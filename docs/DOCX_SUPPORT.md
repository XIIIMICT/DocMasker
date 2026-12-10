# DOCX / OOXML coverage (Phase 5)

DocMasker masks `.docx` at the **OPC package level**. `back/src/masking/ooxml/`
builds a namespace-aware inventory from `[Content_Types].xml` and relationship
files (QName/URI, never hardcoded prefixes), parses selected XML parts with
`defusedxml.lxml` (no DTD, no external entities, no network) and rewrites
text-node slices. Only modified ZIP entries are re-serialized; **all other
entries are copied byte-for-byte**. `python-docx` is no longer used for masking.

## Processed (masked and restored)

| Part / content | How |
|---|---|
| Main document body, tables, nested tables | `w:t` grouped by closest `w:p` |
| Default / first-page / even-page headers & footers, tables inside them | resolved through relationship Type URI; shared parts once |
| Hyperlink visible text **and** external relationship `Target` | `w:t` + `TargetMode="External"` attribute allowlist; link element preserved, target restored on unmask |
| Footnotes / endnotes | `word/footnotes.xml`, `word/endnotes.xml` |
| Comments (text + author/initial metadata) | `word/comments.xml` and its text nodes |
| Tracked changes (`w:ins`, `w:del`, `w:delText`) | `w:delText` is text-bearing; deleted PII is masked |
| Text boxes / shapes | `w:txbxContent` nested paragraphs + DrawingML `a:t` |
| Content controls (`w:sdt`) | nested WordprocessingML paragraphs |
| Document properties | `docProps/core.xml` (creator, title, subject, description, lastModifiedBy, keywords, category) and `docProps/app.xml` (Company, Manager) |
| Alt text / title / description | explicit attribute allowlist on `wp:docPr` (`descr`, `title`, `name`) |
| Other text-bearing XML parts | found through the package inventory; processed when they carry one of the supported text QNames |

One entity spanning several runs/text nodes within one paragraph becomes
**one** placeholder. Independent document-property fields (title, Company, Manager…) and external relationship targets are each
processed as their own container — they are never concatenated, so two fields
with the same FIO cannot merge into a false cross-field entity. Key numbering is
document-wide across every processed part (`MaskKeys`). Masking and
restoration use the same inverse text-node rewrite. Author/last-editor fields use
separate whole-property labels and field-bound recovery; see
[reversible author metadata](CORE_METADATA.md).

Each text-bearing container is passed to the detector with `prefilter=True`
(Phase 7): detectors whose cheap precondition cannot match are skipped, while
`always_mask` literals still run over the full text. This makes documents with
thousands of PII-free paragraphs cheap; see `docs/PERFORMANCE.md`.

## Not processed (documented limitations)

- **Raster/vector image pixels** — no OCR in this scope. `raster_image_ocr:
  "not_performed"` is reported in `manifest.json`; images are copied through
  unchanged. Do not claim full image-content anonymization.
- Field codes / `w:instrText`, hidden `w:vanish` text, custom XML data, chart
  cache values and embedded OLE/binary objects are **not** treated as ordinary
  text-bearing WordprocessingML.

## Rejection (strict blocking, §6.4/§6.5)

A package is rejected with a clear non-PII error (HTTP 422) when it contains
**embedded binary/OLE objects** (`*.bin`, `word/embeddings/*`) that cannot be
inspected safely, or malformed/unsafe XML (DTD, external entities, oversized
part). There is no "best-effort warning" for supported content: the normal path
is a successful result with `complete: true` in `manifest.json`.

There is **no** `X-Docx-Unsupported-Parts` plumbing and no frontend warning —
that mechanism was removed in Phase 5.

## Result manifest (§7)

Both sync and job file operations return the same flat ZIP and the same
versioned `manifest.json`:

```text
mask_file:   <base> (замаскированный).docx + <base> (ключи демаскировки).yaml + manifest.json
unmask_file: <base> (демаскированный).docx + manifest.json
```

The manifest carries `schema_version`, `operation`, `status`, `complete`,
ruleset/config versions, input hash/size, output names, `statistics`
(occurrences/unique by label, `unused_keys` for unmask), `coverage`
(processed parts, unprocessed *text* parts, rejected parts, OCR status) and
`cache`. The frontend requires and validates it — a missing/malformed/wrong
version is a clear result error, never "0 entities". Semantic metadata no
longer lives in `X-Masked-Count` / `X-Masked-Breakdown`; both were removed.

## Tests

`back/tests/test_ooxml.py` builds synthetic OPC fixtures by hand: default
namespace and custom-prefix variants, PII beyond byte 65,536, footnotes,
endnotes, comments, tracked deletions, text boxes, content controls, core/app
properties, alt-text attributes, external relationship targets, shared parts,
malformed XML, embedded objects, and mask → keys → unmask round-trips with
byte-for-byte preservation of an unrelated PNG entry. Sync/job manifest parity
is asserted with the same source and config. `front/e2e/smoke.spec.ts` includes
a manifest-required/validated-statistics case.

## Human review

`POST /api/review-file` runs the existing detector on each logical OOXML
container and returns part/container coordinates plus exact slices in its
underlying text nodes. The browser maps proposals to the DOCX preview only
when paragraph text and position match exactly (with a unique-text fallback
for rendered sections without matching paragraph order); ambiguous or
unmatched preview text is left unhighlighted rather than guessed. At export,
`POST /api/apply-review` revalidates selected ranges against the unchanged
source package and rewrites only accepted decisions. Review is synchronous and
uses the configured sync DOCX size and paragraph thresholds. The returned
DOCX removes tracked deletions/changes and comments and clears other `docProps`
text. Nonempty author/last-editor fields instead receive neutral labels; their
originals live only in separate YAML and can be restored to those two fields.
Restoration does not revive cleared metadata or discarded revision/comment history.

Optional sums are available only in the DOCX review flow in the first release.
They include numeric currency values, Russian cardinal amounts with currency
words, paired numeric/word forms, and values in simple unmerged Word tables
whose headers identify monetary columns. The reviewer must explicitly enable
the separate «Суммы» category. Paired forms are replaced in both exact numeric
slices. A detected mismatch or a simple quantity/price/VAT/total relationship
is shown as a warning for manual review; the system does not guess whether an
amount is reconstructible or calculate a substitute. Before export, the original decisions and complete automatic range sets are
validated, then each changed result container is compared with the exact
expected replacement string. This does not claim semantic residual-copy or OCR
coverage. Amount decisions are independent; remaining compatible canonical
copies receive a location warning without automatic acceptance.
See [DOCX money review](DOCX_MONEY_REVIEW.md) for the full coverage table.

The three steps use neutral HeroUI cards and a compact segmented step switcher
above the Word/Excel review workspace, matching the Excel placement. Switching
steps animates Kashtanka across the three segments and leaves a fading paw
trail. Preview and workbook sheet tabs use a compact height. On
step 2, the type filters and selectors are rounded dropdown buttons. The
accept, reject and edit buttons use the library's primary, danger-soft and
tertiary variants. Step 3 groups document and key downloads on the standard
sidebar card. Masked values remain highlighted in the on-screen DOCX preview.

The marked original is the initial review view. Proposal detection does not
construct a complete masked DOCX/YAML bundle or wait for `/api/apply-review`.
Result/key tabs request that provisional bundle on demand; completing all
decisions prepares the final result. One effect and a source/analysis-bound
in-flight guard prevent duplicate preparation requests. Source/type changes
abort stale uploads and job polling; final server validation remains unchanged.

Disable individual «Принять» and bulk acceptance until the displayed Blob
has rendered and its exact structural highlights have been applied. Readiness
is bound to the Blob identity, including render/binding errors. Keep the
«Готовим предпросмотр…» status while waiting. A superseded renderer prepares
its DOM separately and cannot overwrite the live document. The first ready
click accepts the selected proposal. Regression scenarios:
`front/e2e/docx-preview.smoke.spec.ts` (delayed result, delayed source, key
preview and replacement source) and `front/e2e/docx-money.smoke.spec.ts`
(Unicode/runs, independent occurrences, manual pending and source readiness).
XLSX behavior is unchanged.

### Preview paragraph scope with page headers

The DOCX main-part paragraph index counts body/table paragraphs, independently
of header/footer OPC parts. In the rendered viewer, enumerate paragraphs inside
`article` for main-part review highlighting and result navigation. Page headers
and footers repeat in the DOM and must not shift those indexes; appended notes
are outside the body scope as well. Text and code-point range checks remain
exact: a mismatched body paragraph is still refused rather than replaced by the
first same-text match. Unit regressions cover repeated headers and duplicate
body paragraphs across pages. The synthetic browser scenario in
`docx-money.smoke.spec.ts` selects the second identical amount with a repeated
header, rejects the first, downloads the final DOCX and checks the exact two
source paragraph positions.

On step 2 in the original-with-marks view, hovering or focusing any review card
centers and highlights its exact source fragment. Hover uses separate preview
state: it does not reorder cards, change the selected review decision, accept
anything or request a new server preview. Returning to the same card after
manual scrolling centers it again. A click still opens the card's editing
controls. The cached source paragraph/range validation remains authoritative;
hover never substitutes another equal-text occurrence.

### Returning from a result

Clicking step 2 opens the marked original, retaining source/decisions. A manual
addition remains pending until explicitly accepted, invalidates the old output
and produces a new document/key pair on generation. Browser regression:
`front/e2e/reopen-review.smoke.spec.ts`, including a non-organization type.

### Renderer tab glyphs and review coordinates

The installed docx-preview renderer displays `w:tab` as an em-space glyph,
whereas source review offsets enumerate text-bearing OOXML nodes. The preview
element factory tags only these generated layout spans. Exact paragraph/range
validation and manual selection ignore their text, while preserving the glyph
and layout on screen. Literal source spaces, including em spaces, remain
significant. Source indexes and code-point offsets are unchanged; no fuzzy
matching or first-occurrence fallback is allowed. Preview-only attributes never
enter exported DOCX bytes. Regressions cover split runs after a tab at paragraph
108, duplicate paragraphs and manual selections across tabs.
