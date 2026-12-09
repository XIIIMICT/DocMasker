# Reversible money masking in XLSX

[Русский обзор](MONEY_REVIEW.ru.md) · [English overview](MONEY_REVIEW.en.md)

This phase extends the accepted [money detection/review MVP](XLSX_MONEY_REVIEW.md)
inside the existing XLSX workflow. It does not change the DOCX algorithm.
The monetary analysis checkbox is off for a new upload. With it off, detection
is not run and monetary export payloads are rejected. With it on, each original
occurrence requires an independent explicit decision. Detection, preview and
confirmation are different operations; bulk acceptance of ordinary identifiers
does not accept money. Source changes and a new analysis invalidate decisions,
previews, impact acknowledgement and generated downloads.

Author/last-editor properties are protected separately in every final export,
including amounts-off exports. Their field-bound recovery wraps the existing
money package without changing its formula/chart undo patch; see
[reversible author metadata](CORE_METADATA.md).

## Validation and output

`xlsx_money_export.py` recomputes money candidates against the original bytes
and requires the same source SHA-256 and complete, unique candidate ID set.
IDs bind sheet, address and exact cell-local text range. Unknown IDs, formula
observations, extra fields, stale sources, pending final decisions and overlaps
with other masks fail atomically with a Russian error and no output bundle.
A numerical value whose raw decimal lexeme cannot round-trip through the
existing reader is refused rather than silently rounded.

Only accepted occurrences become `[AMOUNT_N]`. A number becomes a string cell;
a text cell retains its unselected text and rich-text runs. A text number format
ensures that a source format such as `;;;` cannot hide the replacement.
The shared `MaskKeys` allocator retains existing Russian YAML sections and
placeholder syntax. Equal originals may share a key, but never a decision.
Unaccepted same-value monetary candidates are listed as possible copies with
source addresses. They are not automatically changed. Contract numbers are
not promoted into monetary candidates by value equality.

The backend reads values and styles with openpyxl. For an export with accepted
money, `xlsx_money_package.py` applies small edits to the original OPC package
instead of asking openpyxl to reserialize unrelated objects. Worksheets,
shared strings, styles and charts are located through relationships, not an
assumed chart or sheet filename. Unaffected ZIP parts are copied unchanged.
Without accepted money, the previous exporter and YAML writer are retained.

## Preflight and supported dependencies

Before final export the UI requests `/api/xlsx-money-impact`. A compact standard
HeroUI card opens a standard HeroUI modal with changed addresses, chart actions,
possible copies, limitations and blockers. The user must acknowledge the plan.
The server independently repeats validation and dependency handling on export;
a client acknowledgement cannot override a server refusal.

| Element | Handling | User-visible result |
|---|---|---|
| Independent values, styles, sheets and ordinary chart parts | Preserve | No arbitrary removal |
| Direct/transitive ordinary arithmetic, including row VAT | Hide affected result and remove its old formula/cache from XLSX | `[Скрытый расчёт]`; restoration data only in separate keys |
| Explicit `SUM`, optionally wrapped by `ROUND` | Rebuild over the original range containing only open numerical values | Safe cache and guarded formula; no open numbers gives `[Нет открытых сумм]`, not a fabricated zero |
| `COUNT` / `COUNTA` | Preserve non-monetary count when dependencies are supported | Count does not expose a protected sum |
| Bar/line/area/pie/doughnut chart with supported one-dimensional sources | Replace affected series sources and old caches with open-only literal snapshots; clear old manual numeric axis bounds | Title `Итоги по открытым суммам`; independent charts remain untouched |
| Fixed total or fixed VAT linked by row context | Cannot establish safe derivation | Block; explicitly review the fixed value or supply a supported source formula |
| Unsupported affected functions, cycles, shared/array/dataTable ranges | No guessed evaluation | Block with location and action |
| Opaque formula containing nontrivial numeric constants | Cannot prove independence from a saved total | Block |
| External/indirect/named references or data-fetch functions | Never request or execute | Block where independence cannot be established |
| Pivot cache/table, binary/OLE/macro, images, comments, custom XML, unsupported extensions/metadata | No universal leak scanning or reversible removal | Conservative refusal, even if potentially independent |
| Affected chart with hidden or ambiguous source visibility, manual labels or unsupported type | Cannot safely rebuild | Block |

`xlsx_money_formulas.py` is bounded Decimal arithmetic, not an Excel engine.
It supports explicit cell/range references, unary/binary `+ - * /`, parentheses,
`SUM`, `ROUND`, `COUNT`, `COUNTA`. Range and chart point limits apply. It neither
opens external sources nor runs macros. Old orphan shared-string entries and
calculation-chain caches affected by the changes are removed reversibly.

A chart is an **open-only snapshot**: it stays visible after reopening and
recalculation, but must be rebuilt if the recipient later edits open data.
Its original sources and chart relationships are restored by the YAML cycle.

## Separate recovery keys

The existing YAML sections remain unchanged. A bounded comment
`# xlsx-money-recovery-v1 ...` holds compressed changed-cell fragments,
affected chart fragments, small calculation/relationship metadata, orphan
shared-string fragments and appended style undo data. It does not contain the
whole original workbook. It contains original confidential values and must be
stored separately from the masked document. Nothing from this recovery payload
is embedded in the XLSX, its comments, charts or hidden sheets.

A nonsecret workbook marker identifies a monetary bundle; SHA-256 binds keys
to the exact masked XLSX. Missing/foreign/corrupt keys fail explicitly.
Restoration returns original numerical types, text, formats, supported formulas
and chart relationships; byte-for-byte ZIP identity is not promised.
**Re-saving or editing the masked XLSX changes its hash and invalidates these
keys. Retain the untouched downloaded XLSX for restoration.** Opening without
saving is compatible; recalculation checks use disposable copies.

## Honest coverage

| Source | Checked/changed | Remaining limit or action |
|---|---|---|
| Ordinary and hidden cells/rows/columns/sheets | Detection and source-bound replacement | Hidden locations may not be navigable in the browser viewer |
| Cell-local textual money, rich text | Exact accepted spans | Other spans remain by explicit review decision |
| Numerical and formula caches | Affected supported dependencies rewritten | No general formula engine or arbitrary dependency guarantee |
| Supported charts and saved series caches | Relationship-based rebuild | Snapshot limitation above |
| Ambiguous headings, units and formats | Detection observations retained | Unknown normalization remains unknown after confirmation |
| Same-value candidate copies | Warning with exact location | Operator must decide whether to protect them |
| Worksheet names | **Not masked** | Organization names in tab titles remain visible; sheet renaming with reference/YAML restoration is a separate feature |
| Unsupported objects and unconnected package parts | Conservative refusal | Simplify a synthetic copy or process separately |
| Raster contents | No OCR | Monetary export containing these objects is conservatively blocked |

No original documents, formulas, values, names or keys are written to diagnostic
logs. See [Security](SECURITY.md) for private source-session retention.

## Regression commands

Run against disposable PostgreSQL/Valkey with synthetic `exceptions.example.yaml`,
a writable `JOBS_DIR` and no developer `.env` in the test working directory.

```sh
uv run --directory back pytest -q tests/test_xlsx_money.py tests/test_xlsx_money_option.py tests/test_xlsx_money_export.py tests/test_xlsx_money_formulas.py tests/test_xlsx_money_full_cycle.py
uv run --directory back ruff check
uv run --directory back ruff format --check
uv run --directory back ty check --python-platform linux
bun run --cwd front test --coverage
bun run --cwd front typecheck
bun run --cwd front lint:check
AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15002 E2E_BASE_URL=http://127.0.0.1:15002 bun run --cwd front test:e2e --project=smoke e2e/xlsx-money-cycle.smoke.spec.ts e2e/xlsx-money.smoke.spec.ts e2e/xlsx-delivery-progress.smoke.spec.ts e2e/docx-money.smoke.spec.ts
AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15002 E2E_BASE_URL=http://127.0.0.1:15002 bun run --cwd front test:e2e --project=xlsx-review
```

Synthetic fixtures include a simple book, a cached protected-amount/open-amount
book, and 100 records with VAT, organization summaries and a chart. The delivery
report records real downloads, recovery, native Excel recalculation and actual
results separately from this test inventory. No deployment is implied.

## Review navigation and completion

Money cards open the exact worksheet/cell and display the original numeric cell
or code-point-bound text fragment beside the viewer. A decision advances to the
next pending amount. Bulk acceptance lists all eligible pending occurrences in
a separate explicit confirmation; rejected items, conflicts and formula
observations are excluded. It does not approve the dependency plan.

After all entity and money decisions are resolved, the sidebar reports plan
preparation, refusal, or required acknowledgement. The plan dialog offers
«Подтвердить план и сформировать результат» only after explicit acknowledgement.
It opens step 3 with statistics and the existing XLSX/YAML/ZIP, print and email
draft actions. A blocked plan never generates a partial result. Regression:
`front/e2e/xlsx-money-navigation.smoke.spec.ts` (simple and summary/chart books).

Returning from step 3 to step 2 selects the marked original rather than the
masked result. Existing entity decisions survive; new manual entity assignments
invalidate the download, and regeneration returns a new XLSX/YAML pair. This
also supports manual amounts through the separate source-bound monetary validator.
See `e2e/reopen-review.smoke.spec.ts` and `e2e/xlsx-manual-money.smoke.spec.ts`.

## Manual monetary selections

On step 2, the selected-type menu exposes «Суммы» only when the analysis includes
`amount` and the target is one cell or an exact cell-local text fragment. It
creates a pending monetary candidate, never a legacy accepted assignment. The
operator confirms it explicitly. Whole numerical cells use the raw XML decimal
lexeme; text selections bind the full original cell text and Python-code-point
range, checked against whole grapheme boundaries. A strict decimal/currency
parser refuses ambiguous text instead of guessing. Normalized numeric scale
remains unset for manual cells; the card asks the operator to check it.

`xlsx_manual_money.py` validates these selections against the immutable source.
Its candidates join the existing complete decision set and dependency/cache
protections. Formula owners and shared/array/dataTable followers are excluded.
Duplicate detected ranges reuse their original card; overlapping accepted masks
fail atomically. Source/type resets clear manual candidates and downloads.
Manual amounts contribute protected values when rebuilding totals and chart
caches. Recovery retains original numerical types and exact text through the
same separate keys; neither keys nor originals are inserted in the masked XLSX.

Regression: `tests/test_xlsx_manual_money.py` and
`front/e2e/xlsx-manual-money.smoke.spec.ts` cover source binding, pending decisions,
formula ranges, cached totals/charts, real downloads and recovery.
