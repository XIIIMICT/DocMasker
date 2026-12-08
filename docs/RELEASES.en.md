# Kashtanka releases

## 0.1.1 — December 8, 2026

Returning from the result to step 2 now opens the marked original in both
formats, preserving decisions. Add missed fragments of available manual types,
then regenerate and download a new document/YAML pair. Manual Excel money
assignment is not included in this fix.

## 0.1.0 — December 8, 2026

Word and Excel: selectable attributes, monetary masking and explicit review completion.

- Choose all supported types, personal data or a custom set before analysis.
  Money stays off by default. Variants reuse the original source.
- Accepted XLSX amounts export with separate recovery YAML. Supported dependent
  calculations/charts are handled reversibly; unsafe dependencies block export.
- Money cards locate exact cells/fragments and advance after a decision. Bulk
  acceptance lists every affected occurrence before confirmation.
- Acknowledging the dependency plan and choosing to generate opens step 3:
  statistics, XLSX, YAML, ZIP, print and an email draft. The user attaches the
  downloaded document and sends the email manually.
- Improved Word highlight binding/navigation and Excel key previews.
- Dictionary proposals include self-reported employee name/email and consent.
- Same-modal operator guide and release history use small consistent icons,
  responsive tables/cards and both themes, preserving unfinished review.

Limits: worksheet titles remain unchanged; no OCR/PDF/legacy Office support or
universal Excel recalculation. Statistics are not recall guarantees. Recovery
YAML contains original data and restoration patches: keep it separate.

UI history source: `front/src/shared/help/releases.ru.json`. Maintenance and
validation: [HELP_CONTENT.md](HELP_CONTENT.md), [WORKFLOW.md](WORKFLOW.md).
Technical boundaries: [XLSX_MONEY_EXPORT.md](XLSX_MONEY_EXPORT.md),
[REVIEW_TYPE_SELECTION.md](REVIEW_TYPE_SELECTION.md), [HELP_CONTENT_AUDIT.md](HELP_CONTENT_AUDIT.md).
