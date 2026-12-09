# DOCX money review: source ranges, validation and coverage

This contract applies to DOCX only. XLSX money handling is deferred. General
API envelopes, job transport, source-session retention and YAML format remain
in [API](API.md), [security](SECURITY.md) and [DOCX support](DOCX_SUPPORT.md).

## Source coordinates and decisions

Interactive proposals refer to one original `w:p`, including paragraphs inside
cells or text boxes. Text refs are concatenated only within that existing
container; part/container IDs are unchanged. Table headings provide context,
not a concatenated cell value. Metadata, comments and deleted revisions are not
interactive proposals. Other non-paragraph refs are excluded from this flow.

All API offsets are half-open source Unicode code-point offsets. Frontend
`docx-coordinates.ts` is the shared bidirectional code-point/UTF-16 conversion.
It checks the exact source substring without normalization and uses grapheme
boundaries. Cross-paragraph/cell selections and partial graphemes produce a
visible error. A selected proposal that cannot be mapped exactly produces an
error rather than selecting a nearby occurrence. A page renderer that does not
render a text part cannot provide an interactive highlight for that part.

Automatic amount highlights use each `mask_range`, including signs and both
ruble/kopeck parts. Currency words remain outside those marks. A manually edited
proposal highlights the complete selected span. Editing boundaries, merging,
or changing type resets the proposal to pending and clears stale money metadata
and automatic ranges. Conflicts preserve both cards and their decisions and
show an error. Pending preview masks are provisional; final downloads require
zero pending proposals and keep the pending count visible.

Money proposals have independent decisions even when text matches exactly.
Other entity grouping behavior is unchanged. The separate bulk action remains
explicit. The UI warns about nonaccepted proposals with an equal canonical
Decimal value, equal currency and compatible role, and links to their location.
It does not include unrelated identifier proposals. Manual edits clear money metadata immediately. On explicit acceptance, an exact
source-locator request derives fresh monetary metadata when the manual span
contains exactly one supported money candidate. This never restores automatic
mask ranges or accepts another occurrence. If no canonical amount can be derived,
the UI asks the operator to check repeats by search; arbitrary manual phrases
are not claimed to have semantic matching.

## Recognition

A single current-column money heading is sufficient. Examples: `Цена, руб.`,
`Стоимость`, `Стоимость, ₽`, `НДС, руб.`. Role/currency are inferred from that
column, while explicit currency in the cell takes precedence; conflicts warn.
Neighbouring headings are used only for formula warnings. Unknown currency
remains unknown. Merged/nested or inconsistent tables do not inherit an assumed
header. Rates, quantity/identifier headings are excluded.

Full `DD.MM.YYYY` and `YYYY-MM-DD` source intervals are protected before numeric
parsing; `12.05 руб.` is still a price. Decimal rubles and kopeks are combined
before applying the sign, preserving the original slices for keys. Ambiguous
`1,250` is not assigned a guessed value. Russian cardinal text must be contiguous
and cannot cross digits, punctuation, foreign text or sentence boundaries.
Only different numeric/word kinds with equal canonical values and compatible
currency form a linked proposal; mismatches stay separate and warn. VAT included
in a total or charged on top can warn about reconstruction; rates are preserved.
No replacement amount or formula dependency is silently masked.

## Export validation

`ReviewDecision.review_kind` is `automatic` or `manual`. New DOCX clients send
this field explicitly. For automatic amounts, every nonempty `mask_range` and
the entire range set must match the recomputed original proposal; missing or
partial sets fail. Recompute once per source container within the request.
Manual decisions replace their whole exact source span, may be undetected, and
must not carry stale automatic ranges. Legacy decisions without the field
retain their older full-span behavior when no automatic range set is supplied.
Both card spans and actual replacements must be nonoverlapping.

All mismatches reject the application; there is no partially downloadable result.
After serialization, each rewritten container is compared with the exact string
expected from the validated replacement plan. This proves which occurrence was
replaced, even if an equal rejected occurrence remains. A reduction in `.count()`
is not used as proof. Keys and unmasking remain unchanged. The placeholder
inherits the first affected run's style; restoration does not promise to restore
individual styles inside the replaced span.

## Coverage and user disclosure

The UI always shows a coverage notice after detection. `custom_xml` is added to
`coverage.unprocessed_text_parts` if customXml is present, even if recognized
`w:p/w:t` inside it happens to be processed. This is not a claim of full scanning.

| Part | Interactive proposals / display | Export | User disclosure |
|---|---|---|---|
| Body and tables | Yes for supported paragraph text; exact marks | Validated accepted spans, exact result check | Source/result and review cards; conflict errors |
| Headers/footers | Yes on backend; display requires renderer text and exact mapping | Same accepted-span validation/check | Location on card; selected mapping failure is visible |
| Footnotes/endnotes | Yes on backend; same renderer restriction | Same validation/check | Card location or mapping error |
| Text boxes | Paragraph proposals; display requires rendered text | Same validation/check | Same mapping rule; synthetic regression |
| Comments | No | Comment parts/links removed, not scanned as money | Explicit removal notice |
| Deleted revisions, including `w:delText` | No | Removed, not scanned as money | Explicit removal notice; synthetic duplicate regression |
| Metadata | No | Author/last-editor fields receive reversible neutral labels; other docProps text is cleared, not scanned for money | See [field-bound metadata recovery](CORE_METADATA.md); other cleanup is not reversible |
| customXml | Recognized paragraph tags only; arbitrary data is not guaranteed | Recognized tags may be rewritten; other content is retained unchecked | Generic notice plus incomplete coverage marker |
| Raster images | No OCR | Copied without inspecting pixels | Explicit no-OCR notice |
| Embedded OLE/binary packages | No | File rejected, including embeddings/ and `.bin` | Error; no export |

Absence of a warning is not evidence that a part was scanned. Exact replacement
verification is not a guarantee against semantic equivalents or reconstruction.

## Regression and performance evidence

`back/tests/test_money_review_regressions.py` covers single-column tables, column
roles/currency conflicts, dates, signed kopeks, contiguous words, independent
occurrences, direct invalid/overlapping API plans, grapheme splits, text boxes,
deleted duplicates, supported parts/customXml, round-trip restoration, deliberate
wrong-occurrence corruption, and one detector call per export container.
Frontend units cover conversion, exact source marks, rejected cross-container
selections, combining sequences and remaining-copy rules. Browser
`e2e/docx-money.smoke.spec.ts` uses real backend responses and downloads the final
DOCX for the second-occurrence scenario; it also checks invalid selections and
independent decisions with copy warnings.

Optimization was measured only after correctness regressions passed. The fixed
synthetic dataset has 100/400/1200 repeated money pairs in one paragraph.
Word tokens are indexed once instead of rescanning every currency prefix;
candidate overlap filtering uses a sorted sweep; export re-detection is indexed
once per container. Source bytes, candidates, roles, ranges and warning hashes
are compared before/after. Exact timing and bounded baseline timeouts are
recorded in the task delivery report; these timings are not a production SLA.

### Follow-up: shifted Word rows and complete graphemes

Header inference conservatively excludes rows with `w:gridBefore` or
`w:gridAfter`. If the first heading row is shifted, no heading context is
inherited for that table. Otherwise shifted data rows are skipped for context
inference, while unshifted rows keep their existing behavior. Explicit currency
values can still be detected without a heading. Equal physical cell counts do
not prove alignment with the same logical Word columns; quantity `4` must not
inherit a price heading from a shifted row. This is a conservative fallback,
not full reconstruction of Word's logical grid.

The server uses Python 3.15.2 `unicodedata.iter_graphemes()` over the complete
original paragraph. Grapheme boundaries are computed once per export container
and shared by all card/mask-range checks. They are never inferred from separate
runs or a manually maintained list of combining character categories. Half of
`🇱🇻` or `👍🏽` is rejected with a JSON 422 and no document, including when its
code points are split between runs. Whole clusters remain valid manual spans,
and their separate YAML keys restore the exact original text.
