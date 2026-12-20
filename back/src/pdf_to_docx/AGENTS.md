# pdf_to_docx/ — scanned-PDF editing and Office export

See `docs/PDF_TO_DOCX_MVP.md` and `docs/OCR_TEXT_REVIEW.md` for the product
contract. The enclosing PDF handler owns isolation and source binding.

- Text, table rows, cell strings, rectangular merges and provenance are bound
  to the corresponding raster and explicit page confirmation. Re-OCR and
  spelling suggestions are advisory; never silently accept either.
- XLSX cell text is data even when it begins with `=` and leading zeros must
  survive. Reject overlapping/out-of-bounds merges or merges hiding non-empty
  cells. Pass money suggestions to the Office review only when the exact
  exported workbook hash matches and keep every suggestion unconfirmed.
- `dictionary.verify()` checks pinned hashes and attribution before use. Do not
  replace the local dictionary with a network service or log recognized text.
- Exported DOCX/XLSX is unmasked user data. The separate handoff enters the
  normal owner-scoped Office analysis; its recoverable original is that export.
