# Editable export from scanned PDF

The PDF conversion workflow recognizes pages locally and displays editable
paragraphs and table cells alongside their source raster. It offers page
rotation, region re-recognition, paragraph/table editing, row and column
changes, rectangular cell merges and local dictionary suggestions. Each page
must be checked by the user; suggestions are never silently applied. The
recognizer cannot guarantee text, table geometry, reading order or complete
coverage, so the editable result needs comparison against the scan.

DOCX and XLSX are separate exports. Cell values in XLSX are written as text,
including strings beginning with `=` and leading zeros, rather than evaluated
as formulas or converted to numbers. Merges are rejected if they overlap,
leave the table or would hide content. Optional money suggestions travel only
with the exact exported workbook digest and remain pending in the Office
review; no amount is masked merely because it was proposed.

«Скачать распознанный файл» downloads unmasked content. «Передать на
маскирование» starts the ordinary Office review, using the produced DOCX/XLSX
as the recoverable original. The original source scan is not recovered by an
Office pair created from that export. PDF limits, isolation and retention are
described in `docs/PDF_OCR_MVP.md`; editor behavior is in
`docs/OCR_TEXT_REVIEW.md`.
