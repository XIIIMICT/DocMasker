# Excel review and recovery

The authenticated [Office workflow](API.md) accepts a single XLSX or XLSM in
`POST /api/office/documents` with an Excel [profile snapshot](MASKING_CONFIGURATION.md).
Both formats use the same review, revision checks and confirmation. Editing
decisions revokes the previous result. A successful confirmation produces a
macro-free XLSX and its separate version 2 recovery file.

**Keep the downloaded XLSX unchanged.** Recovery uses that exact file and
its matching recovery file. Saving a copy from a spreadsheet editor can change
the bytes and invalidate the pair. Recovery returns the complete original
upload, including its original file type, properties and any VBA project.
**A recovered XLSM can contain macros.** Open it only if the original source
is trusted. The service never opens Excel, evaluates formulas or runs VBA.

The confirmed result can be printed from the review. The browser builds tables
from saved visible cell values, skips hidden sheets, rows and columns, and
splits wide sheets into column bands. It does not reproduce spreadsheet
formatting or calculate formulas. The print frame is sandboxed and cannot make
network requests; recovery keys and the original workbook are not printed.

## Import

The worker checks the actual OOXML workbook content type against the requested
extension. Only simple packages with known internal relationships are accepted.
An XLSM may contain a single opaque `xl/vbaProject.bin` with a consistent type
and workbook relationship. Normalization removes all three before the workbook
library sees the data. A macro-enabled workbook without a project is also
accepted. An XLSX with active-content markers is rejected.

The converter identifier is `xlsx-raw-v1` for both formats. The worker keeps
the original and normalized hashes separately. Analysis uses the normalized
XLSX, the selected labels and the saved profile. Confirmation rechecks this
context and reconstructs the proposals and cell locations from that same
source. The Office workflow binds the result to the decision hash, engine,
converter, revision and operation token.

### Resource limits

The deployment upload limit can be lower. The Excel reader imposes these
additional ceilings before workbook loading or export.

| Resource | Ceiling |
| --- | ---: |
| Input, normalized workbook and exported XLSX, each | 25 MiB |
| Expanded package | 128 MiB and at most 10 times the configured reader limit |
| Single expanded part | 32 MiB |
| Content types or a relationships part | 2 MiB |
| ZIP entries | 10,000 |
| XML elements across the normalized package | 400,000 |
| Worksheets | 256 |
| Serialized cells and shared-string entries, each | 10,000 |
| Positions covered by merged ranges per sheet | 10,000 |
| Sum of last row × last column across sheets, including merges | 250,000 |
| Cell text, counting each shared-string use | 2,000,000 characters |
| Proposals and cumulative cell text repeated in proposals | 10,000 and 3,000,000 characters |
| Workbook names and collected formula references | 1,024 and 25,000 |
| Formula length including the leading equals sign | 8,193 characters |
| Tokens per formula expansion and maximum name depth | 4,096 and 32 |

The reader rejects ambiguous paths, duplicate names, encrypted members,
unsupported compression, suspicious expansion, inconsistent sheet mappings,
overlapping merges and malformed cell addresses. Sparse sheets are bounded
before row iteration. Legacy XLS, password-protected books, comments,
drawings, external links, embedded objects, controls, signed VBA projects,
custom XML, headers and footers, and unsupported extensions fall outside the
import subset.

## Review and confirmation

- The review covers non-empty cells on visible, hidden and very hidden sheets.
  The sheet state, cell coordinate and hidden row or column status accompany
  the cell text. A merged cell uses its top-left value.
- Text detection uses the selected profile, with field and column context for
  identifiers and names. Recognized numeric identifiers can include leading
  zeroes from their display format. Amount detection reads raw decimal values
  and reports uncertain observations separately.
- Every automatic proposal needs an explicit accept or reject decision.
  With no automatic proposals, confirmation also needs `allow_no_matches`.
  Manual selections must name an existing cell and selected label, match the
  exact source substring, and respect Unicode boundaries. Numeric cells can
  only be replaced whole. Text amounts must be unambiguous. Overlapping
  accepted spans and collisions with literal placeholders prevent export.
- A formula and every existing cell in a referenced range are protected.
  Cross-sheet references, fixed global names, validation rules and conditional
  formatting participate in this check. A protected proposal carries
  `formula_target`. Reject it to leave that input unchanged. The server
  enforces the same rule for manual selections and ignores client claims
  about the position or protection status of automatic matches.
- Unsupported formula constructs stop review. Examples include dynamic
  references, unknown functions, structured or external references,
  array and shared formulas, whole-column ranges, local or cyclic names,
  relative named ranges and relative references in copied validation rules.
  Names must use sheet-qualified absolute cell references. The service
  preserves supported formulas, drops cached results and requests full
  recalculation on opening. Viewers without calculation support may show
  empty formula results until a spreadsheet application recalculates them.

## Export and privacy

The exporter rewrites affected OOXML cells, retaining surrounding rich-text
runs, sheet structure, styles, number formats and merged ranges. It removes
unused shared strings, renumbers remaining references, clears core and
extended properties, and rebuilds the ZIP envelope without source comments
or file timestamps. It verifies replacement text and checks the output for
remaining accepted values. A copy left in another cell can prevent export
even when that other proposal was rejected.

Sheet titles, defined names, formula text and formatting are preserved.
Automatic detection focuses on cell data. Inspect these additional surfaces
for sensitive information before sharing the workbook. Rejecting a proposal
also leaves its value visible. The downloadable recovery file contains the
authenticated original recovery envelope. The worker discards the internal
placeholder map after confirmation.

## Focused regression tests

From the repository root, run

```sh
uv run --directory back pytest -q tests/test_office_xlsx.py tests/test_xlsm_input.py tests/test_xlsx_money.py
```

The fixtures use synthetic OOXML and an inert project marker. Tests inspect
the exported package, reopen workbooks, and compare the recovered XLSM with
the complete original bytes.
