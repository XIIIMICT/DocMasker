# Attribute selection before analysis

[Русская инструкция](REVIEW_TYPE_SELECTION.ru.md)

## Scope and compatibility

This phase adds one format-specific selection to the existing DOCX and XLSX
review workflows. Detection algorithms, Word paragraph coordinates and the
[accepted XLSX money dependency/export rules](XLSX_MONEY_EXPORT.md) are reused.
It does not rename Excel sheets, persist presets between visits or add bulk
monetary acceptance. The text-only masking API is unchanged.

`back/config/masking/review_types.yaml` is the canonical policy. Each format has
separate supported/default lists, intersected with the active label catalogue.
Both current UI defaults retain all nine previous non-monetary types and leave
amounts off. `All` includes every available type, including organizations and
amounts; it never confirms a finding. The personal preset comprises person,
phone, email, link, address, SNILS, Russian passport and bank details. Its exact
localized composition is displayed beside the standard HeroUI controls.

The legacy API distinction is intentional: an omitted selection preserves
the previous `include_amounts` behavior (DOCX analysis defaults false; XLSX
analysis defaults true; monetary export still requires explicit opt-in).
The new UI always submits an explicit selection. Explicit empty, duplicate,
malformed and unsupported selections are rejected, never interpreted as All.

## Analysis identity, decisions and conflicts

`review_types.py` owns policy validation, canonical ordering, scoped warmed
providers and deterministic analysis identity. Identity includes the exact
source SHA-256, format, selected types, rule digest, selection policy/version
and XLSX assignments. Provider routing reuses thread-confined initialized
extractors; it does not change overlap precedence or normalize coordinates.
XLSX process caches include the selection version and routed labels; durable
review fingerprints/options include the explicit selection.

Explicit analysis returns an `analysis` object. Subsequent selection/search,
preview, impact and apply requests send its ID and the same selected types.
The server recomputes identity and validates active types and source ranges;
manual decisions and direct requests cannot opt into a disabled type. Money
remains a separate source-bound review payload. All existing dependency safety
checks run regardless of selected non-monetary types.

Changing types clears decisions, assignments, analysis, result files, keys and
impact acknowledgement, then requires analysis of the original again. The UI
announces this reset; this implementation does not restore old decision drafts.
Abort controllers plus generation checks discard delayed analysis/preview
responses. Acceptance remains unavailable before a ready result/preview. Review
shows accepted, pending and rejected counts. Cross-type overlaps are shown as
conflicts or rejected manual selections; they are not silently accepted or
deleted. Server export rejects overlapping active accepted ranges atomically.

## Variants, retention and restoration

Returning to step 1 and changing the type set clears review/output state and returns to selection
using the same source session, not the masked result. It adds no keepalive or
retention extension. The existing source-session access/TTL policy remains;
an expired source returns 404 with a re-upload instruction, not a recreated
session behind the user's back.

Selective downloads use `variant_keys.py` to bind each separate YAML to its
exact downloaded package and key body. A nonsecret ZIP end-comment marker and
a bounded `# review-variant-v1 ...` YAML comment carry only hashes, analysis
identity, selected types and the previous ZIP comment. No keys or restoration
patch enter the DOCX/XLSX. Unbinding restores the exact prior ZIP bytes before
the existing monetary recovery verifier runs. YAML transport LF/CRLF is
canonicalized; original escaped entity values are unchanged. Missing, damaged
or foreign pairs fail explicitly. Legacy unbound packages remain supported.
Keep the untouched downloaded document: editing or re-saving changes its hash
and invalidates the bound keys. Byte-for-byte restored ZIP equality is not a
promise; existing value/type/format/formula/chart restoration guarantees apply.

**Masking sections contain only explicitly accepted occurrences of selected
types** (with existing exact-text key deduplication). The existing bounded
`xlsx-money-recovery-v1` technical patch is preserved without expanding its
scope: an affected original chart fragment can contain open values and labels
needed to restore that chart. Those values are not new masking keys. The patch
is never embedded in the exported workbook. The UI displays:

> YAML содержит исходные данные для восстановления. Не передавайте его вместе с замаскированным XLSX

Step 3 applied-type counts come from the actual server export manifest, not
the selected preset or active filter. When organizations are selected, the UI
explicitly warns that Excel sheet names are not inspected or changed. Existing
format-specific coverage and conservative export refusals still apply.

## Acceptance evidence

Backend: `tests/test_review_types.py` covers both formats/presets, legacy
omission, invalid choices, source/set identity, manual bypass, conflicts,
independent variants and foreign keys, rejected/disabled YAML sections,
source expiry and browser multipart line endings. Its cached-chart case
checks masking sections separately from the technical patch; protected value,
old total and recovery patch are absent from all XLSX parts, open-only totals
remain, and restored chart parts match the original.

Frontend: `review-selection.test.ts` checks form omission versus empty choice
and structural conflict grouping. `attribute-selection.smoke.spec.ts` exercises
presets, stale responses, accepted-type removal and actual variant downloads
with correct/foreign restoration keys for DOCX and XLSX. Existing monetary
full-cycle scenarios perform browser downloads and UI restoration with cached
charts. Commands and environment isolation are in [TESTING.md](TESTING.md).

The picker uses a panel-width auto-fit grid rather than a viewport-based column
count. Standard HeroUI control appearance is retained; layout permits label
wrapping, preserves card insets and scrolls the long Word step-1 panel. Browser
layout checks cover light/dark themes at desktop, tablet and phone widths.

## Local profile-screen successor (unreleased)

The optional new [operator profiles](MASKING_PROFILES.md) screen replaces the
initial picker in the local working version. AI excludes amounts, external
recipients exclude organizations and amounts, and public release includes all
supported types. Use the upper Change profile action for another variant. Legacy defaults/API omission above are
unchanged. Opening profile settings preserves review; only explicit rerun resets
it. The previous picker remains behind `NEXT_PUBLIC_MASKING_PROFILES=false`.
