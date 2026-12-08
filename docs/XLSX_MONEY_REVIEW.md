# XLSX money review MVP

This document records the initial read-only detection/review phase. The current
opt-in export and recovery extension is specified in
[XLSX money export](XLSX_MONEY_EXPORT.md); it supersedes the read-only UI and
export-isolation statements below when an explicit monetary export payload is
supplied. With no accepted money, the old exporter remains unchanged.

The original phase is read-only review inside the existing openpyxl XLSX pipeline. DOCX money
coordinates, paragraph containers and runs are not reused. Only the tested
`detect_money` text parser is shared. Excel supports `.xlsx` only; no macros,
`.xls`/`.xlsm`, OCR, external requests or formula evaluation are added.

## Contract and isolation

`review_xlsx_in_memory` returns the existing `proposals` and `sheets`, plus
`money_review = {source_sha256, candidates, observations, coverage}`. The same
payload flows through synchronous `/api/review-xlsx` and the existing durable
`review_xlsx` job. Progress reaches 100 only after both analyses complete.

Money candidates live outside export proposals. IDs include the source hash,
worksheet index, real Excel address and, for text, the original code-point
range. Each candidate contains the exact source value/fragment, display value,
number format and format ID, explicit display locale if available, column
heading/unit, display divisor, normalized decimal amount or null, currency or
null, role, reason, warnings and initial pending decision. Local decisions are
`pending` / `accepted` / `rejected`, shown as «На проверке» / «Подтверждена» /
«Отклонена». Equal values are independent. Refreshing the page discards the
review draft, as it does for the other local review decisions.

The UI labels this section «Поиск сумм. Книга не изменяется». It uses the
existing viewer, coordinate navigation and screen-only cell borders. Text
ranges appear in the card; the canvas marks the exact cell, not a guessed
substring location. Hidden locations carry an explicit navigation limitation.
Formula observations have no confirm/reject action. While analysis is pending,
acceptance is unavailable and a preparation status is shown. Decisions do not
invalidate mask previews or enter the mask quality statistics.

Array and data-table formulas own their entire worksheet-local `ref` rectangle.
All stored cells inside it are classified as calculated even when they have
only a numeric cache and no `<f>` element of their own. Formula observations
retain `formula_ref` and `formula_kind`; cache presence, zero and error semantics
are unchanged. Stored empty-cache members also stay calculated. Range lookup
visits stored cells only, without expanding an arbitrarily large rectangle,
recalculating formulas or changing any workbook/export bytes. The two B2:B3
regressions in `test_xlsx_money.py` cover `array` and `dataTable` ownership and
prove that cached B3 is not a confirmable price.

The existing export still accepts only its original complete proposal set.
`amount` is excluded from legacy automatic XLSX masks and legacy assignments. Unknown
money IDs, money-tagged decisions and amount assignments are rejected by the
server. The mask plan has a second explicit amount guard. Client filtering
alone is not the security boundary. No money placeholders or money YAML keys
are generated. Input bytes are never rewritten by this analysis; the existing
export behavior for other entities is retained.

The paragraphs above describe the initial read-only MVP. Current explicit
monetary export and manual selections are documented in
[XLSX_MONEY_EXPORT.md](XLSX_MONEY_EXPORT.md); they use separate validated monetary
payloads rather than legacy assignments.

## Values, formats and context

openpyxl remains the workbook reader/writer. Original numeric lexemes and
formula/cache metadata are supplemented from safe parsing of the same OOXML
package: openpyxl can otherwise convert a stored number to a float/date and
expand shared formulas. No second workbook pipeline or formula engine is used.
All normalization uses Decimal on stored numeric text. Display rounding is
separate and cannot change the normalized amount or restore precision absent
from the file.

- A single monetary column heading or currency format supplies context for a
  numeric candidate. «Цена» and «Стоимость» alone do not imply RUB.
- Currency in a value/format outranks its heading; disagreement is a warning.
  Date, quantity, percent, item-code and identifier headings are exclusions;
  a conflicting currency format is an observation, not a confirmable amount.
- Roles come from the current real column, never its visible ordinal position
  or a neighboring heading. A total/VAT row label applies only to its single
  immediately adjacent value. Ambiguous layouts get no guessed row context.
- Blank rows and blank positions break inherited column context. Currency-only
  second header lines can extend a prior unambiguous heading. Merged monetary
  headers are conservatively excluded and reported for manual inspection;
  a later unmerged heading starts a new context.
- Text cells use exact original spans with their own monetary evidence. Plain
  text digits are not inferred from a header. Dates, account/contract numbers
  and VAT rates remain outside the amount spans. Parenthetical explicit amounts
  are treated as negative; signs, kopecks and nonbreaking spaces are preserved.
- Quoted textual units (thousands/millions) and trailing format scale commas
  are distinct. Header/format unit conflicts or combined scaling signals leave
  normalization empty and show «Масштаб не проверен. Проверьте масштаб».
- With heading «Сумма, тыс. руб.», format `#,##0,` and stored `1250000`, display
  is `1 250`, stored value stays `1250000`, unit is `тыс.`, normalization is
  null. `#,##0,,` is tested separately and displays `1`. No multiplier is applied
  twice. Unknown format/locale semantics also leave normalization empty;
  confirming the card never removes that restriction.

Recognized formats are conservative: General and simple invariant fixed-point
OOXML formats with standard grouping, quoted/escaped literals, standard color
sections and explicit locales 409, 419 and 407. Fraction/scientific/conditional
and other unsupported codes are not guessed. Display is an available formatted
representation, not a promise to reproduce every Excel version/platform layout.

## Coverage and user-visible limits

| Source | Processed | What the user sees / remaining limit |
|---|---|---|
| Ordinary sheets, cells, hidden rows/columns | Yes, stored values and styles | Source address, values, roles; hidden locations require checking in Excel |
| Hidden/veryHidden sheets | Yes | Hidden flag and per-sheet counts; viewer visibility is not promised |
| Simple/multiline headings | Only unambiguous same-column mappings | Blank sections stop inheritance |
| Merged monetary headings | No inherited money context | Explicit observation; inspect manually or rely on cell-local evidence |
| Known formats and locales | Decimal source + separate display | Format code/ID and locale shown |
| Unknown formats/locales/scale combinations | Candidate with own monetary evidence only | Warning and no normalized value |
| Normal/shared formula cells in money context, including empty shared followers | Formula observation only | «Расчётная ячейка»; no confirmation as ordinary money |
| Numeric cache / saved zero | Read without recalculation | «Сохранённое значение, актуальность не проверена» |
| No cache | Not substituted | «Сохранённого значения нет» |
| Error cache / ordinary error cell | Not substituted | «Значение недоступно» and saved code; never zero |
| Direct references to external workbooks / hidden sheets | Recognized explicit syntax only | Warning; no request, evaluation or indirect dependency analysis |
| Formula arithmetic / dependency graph | Not checked | No recalculation or arithmetic validation claim |
| Images, embedded objects, macros | Not analyzed by money review | No OCR or execution; outside this MVP |

An empty candidate list does not mean an uninspected sheet is clean. The panel
always includes coverage and formula/format/heading observations. Diagnostic
logs contain no values, formulas, filenames, documents or restoration keys.

## Regression commands

```sh
uv run --directory back pytest -q tests/test_xlsx_money.py tests/test_xlsx_service.py tests/test_money_review_regressions.py
bun run --cwd front test
bun run --cwd front lint:check
bun run --cwd front typecheck
AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15002 E2E_BASE_URL=http://127.0.0.1:15002 bun run --cwd front test:e2e --project=smoke e2e/xlsx-money.smoke.spec.ts e2e/docx-money.smoke.spec.ts
```

Synthetic inputs only. The delivery report records actual results and skipped
checks, separately from this test inventory. No deployment is implied.

Format references: [Microsoft number format guidelines](https://support.microsoft.com/en-us/excel/review-guidelines-for-customizing-a-number-format),
[OOXML number formats](https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.spreadsheet.numberingformat),
[OOXML cell/shared formulas](https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.spreadsheet.cellformula).
