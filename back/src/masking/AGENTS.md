# masking/ — masking & OOXML hot-path guide

Level-2 guide for the deterministic Russian-text / OOXML pipeline. Architecture,
contracts and durable specs live in `docs/` — link, do not duplicate:
`docs/ARCHITECTURE.md`, `docs/MASKING_CONFIGURATION.md`, `docs/DOCX_SUPPORT.md`,
`docs/PERFORMANCE.md`. Shared backend commands and safety rules are in `back/AGENTS.md`.

## Module map

- `rule_based.py` — the single `RuleBasedMasker`: natasha + phonenumbers + regex providers, span merging, `detect(text, prefilter=False)`, `DETECTOR_ORDER`, thread-local `get_masker`.
- `warmup.py` — runs a fixed synthetic sample in each executor thread at API/worker startup, so thread-local Natasha instances are ready before document work; it never accepts or logs uploaded content.
- `detectors.py` — registry binding stable detector id → label → provider *method name* (`getattr` at run time; import-light, avoids circular import).
- `config.py` — loads/validates/freezes one `MaskingConfig`; `get_config`, `config_digest` (SHA-256 over canonical validated data).
- `mapping.py` — `MaskKeys` placeholder allocation and keys YAML read/write (`yaml12`).
- `ooxml/package.py` — OPC inventory + namespace-aware text-node transformer.
- `ooxml/manifest.py` — the single versioned `manifest.json` builder (mask and unmask).
- `archives.py` — one flat-ZIP builder shared by sync and job paths.
- `docx_service.py` — `mask_docx_in_memory` → (bytes, entities, keys, `CoverageReport`); `unmask_docx_in_memory` → (bytes, unused, coverage).
- `xlsx_service.py` — uses `openpyxl` for workbook reading and writing and
  uses the same detector and `MaskKeys` for text,
  labelled personal names and column-labelled numeric identifiers. Review
  and direct masking share cell detection. Apply re-detects against the
  uploaded original using the same validated row and column assignments, then
  checks every edited range. Preview and export use the same masking plan;
  manual assignments include rectangles and exact cell-local text spans.
  Validate their bounds, labels and canonical source text on every request;
  preserve non-overlapping detections and apply assignments in order. See
  `docs/API.md` for the payload and rectangle limit.
  Prose cells can complete a partial name after an explicit person role and
  with a patronymic. Preserve detections of other types beside that name.
  Preview reuses source/rules-bound detections through the bounded process-local
  `review_cache.py`; manual assignments reuse the original automatic spans.
  The interactive review endpoint retains its synchronous response by default;
  `async_review=true` queues detection as `review_xlsx` and reports row-based
  progress while scanning. Workbook loading is an indeterminate phase.
  Export always re-detects from the original workbook. Never use this metadata
  cache for export validation or store uploaded workbooks in it. Memory/expiry
  boundaries and measurements live in `docs/PERFORMANCE.md`.
  preview-only pending decisions never produce a downloadable workbook. Keep
  the initial detector-free workbook preview bounded to the first 12 rows and
  8 columns. Keep offsets aligned with the review preview and preserve numeric types
  using the
  reversible XLSX keys annotations in `docs/API.md`.
- `docx_validation.py` — `validate_docx_package(_path)`, `upload_limits`; hard size/part checks before OPC work, incremental paragraph counting.
- `executor.py` — `run_cpu` / `run_blocking` bounded offload pools; never call masking or DB work directly in `async def`.
- `windowed.py` — `iter_windows`, `dedupe_boundary_spans` for long-text detection.
- `service.py` — text `mask_document` / `unmask_document` and `mask_text` (back-to-front rewrite).
- `schemas.py` — canonical text DTOs (`MaskResponse` / `UnmaskResponse`, `MaskedEntity`, stats).
- `validate_config.py` CLI — `uv run --directory back python -m src.masking.validate_config` validates config without the app.

## One immutable configuration (no profiles)

- `labels.yaml` is the single canonical label catalogue: sequence = keys-section order, no `order` field (an `order` key fails startup). Published via `GET /api/labels`; the front catalogue is generated, not hand-maintained.
- Lexicons (`config/masking/lexicons/*.yaml`) plus `always_mask`/`never_mask` exceptions are literal typed YAML loaded into one validated frozen snapshot at startup; no hot reload. Invalid YAML, duplicate/conflicting/unknown entries → `MaskingConfigError` at startup.
- Private `exceptions.yaml` is gitignored and mounted read-only; only synthetic values go in `exceptions.example.yaml`. Never commit real PII.
- `never_mask` suppresses only an exact whole detected span (never a larger overlapping one); `always_mask` spans pass the normal overlap policy and key numbering, and no detector/prefilter may suppress them.
- Review proposals tag same-type spans containing configured `always_mask` values with `dictionary_match`; this flag is informational only and must never alter detection or masking. Keep dictionary contents private; see `docs/API.md` and `docs/MASKING_CONFIGURATION.md`.
- `config_digest()` feeds `MASKING_CONFIG_DIGEST` in the cache key: any config change invalidates cached results. Never log the digest inputs.
- `MASK_LABELS` was removed with a loud startup error; setting it fails startup. `profile_id` / `GET /api/profiles` are gone.

## Detector contracts & order

- `DETECTOR_ORDER = (email, link, bank_details, phone, snils, passport_ru, person, address, organization)` is the stable run order and the final tie-break in span sorting. Phone runs before passport to let a recognized phone retain its category. Adding a label = one `_find_*` provider + one `DETECTORS` entry + one `labels.yaml` row (regenerate front catalogue).
- natasha 1.6: use `extractor(text)` for all matches; `.find(text)` returns only the first `Match` (and is iterable → unpacks to ints). No `natasha.OrganisationsExtractor`; `AddrExtractor` yields one `AddrPart` per component, not one whole address.
- `NamesExtractor` over-fires: keep a match only with a given name **and** surname/patronymic that are plausible proper names (`_is_name_token`), with surname pass `_surname_accepted` (role/greeting/топоним/common-noun exclusions). Initials/name-pair fallbacks recover split FIOs. Never drop these guards: `из Сторон`, `Оператор ЭДО`, `Привет Иван` must stay unmasked.
- In `_org_abbrev_re`, apply case-insensitivity only to the legal-form prefix. Keep `_ORG_NAME` case-sensitive so a prefix such as `ПАО СБЕРБАНК` cannot absorb following lower-case prose (`после подписания ...`) as additional organization words.
- Span overlap policy: sort by (start asc, length desc, score desc, detector order); keep a span unless it overlaps a kept one. `_merge_spans` is an O(n log n) sweep, not the old quadratic `any()` scan.

## Keys YAML (reversibility)

- Placeholders are `[LABEL_N]`, numbered per label in document order. `MaskKeys` dedupes by **exact** text: identical repeats reuse one placeholder/key; distinct wordings (case forms of one org) stay separate so restoration is lossless.
- Allocate numbers left-to-right before the back-to-front rewrite in `mask_text`, else the last entity gets `_1`. Unmask is a plain placeholder→value `str.replace`, so order does not matter; `placeholders_from_document` reverses a parsed keys file.
- Keys YAML uses `yaml12` (py-yaml12), not PyYAML 1.1 (which mangles quotes, e.g. `АО "Росхим"`). Writers emit the legacy `Профиль: russian-default` marker; readers accept it, foreign marker values and envelope-less legacy files, ignoring the marker as metadata. No `версия`/`версия_профиля` keys (retired v2 envelope). Section titles come from `labels.yaml`; empty sections are omitted.

## OOXML / DOCX (OPC package level, not python-docx runs)

- `ooxml/package.py` builds a namespace-URI inventory from `[Content_Types].xml` + relationship parts (QName/URI, never hardcoded prefixes), parses with `defusedxml.lxml` (no DTD, entities or network), groups `w:t` nodes by nearest `w:p`, rewrites slices back-to-front. An entity spanning nodes becomes **one** placeholder. Only modified ZIP entries are re-serialized; all others (images, styles, numbering) copied byte-for-byte.
- Standalone text refs (docProps fields, external relationship targets, paragraph-less text) are **separate containers — one field each**, never concatenated. Otherwise `dc:creator` + `cp:lastModifiedBy` with the same FIO form a fake cross-field span and a nonsensical key (`«Иван ПетровИван»`). Regression: `test_ooxml.py::test_metadata_fields_do_not_form_cross_field_entities`.
- All text-bearing parts are processed: body/tables, all header/footer variants, footnotes/endnotes, comments, `w:delText`, `w:txbxContent`, `a:t`, `w:sdt`, docProps core/app, `wp:docPr` alt text, external relationship `Target`. There is no `X-Docx-Unsupported-Parts` plumbing.
- Fail closed with a clear 422 (`OoxmlPackageError`): embedded OLE/`*.bin`, unsafe/malformed XML, oversized parts. Raster pixels are the one documented non-text limit (`raster_image_ocr: not_performed`) — copied, not a blocker.
- `manifest.json` (`ooxml/manifest.py` + `archives.py` + `jobs/operations.py`) is the single source for sync and job file results: versioned `statistics`, `coverage`, input hash, output names, `cache`. The frontend requires and validates it; no `X-Masked-*` headers. Text jobs return the canonical DTOs in `result.json`.
- Flat ZIPs: `mask-file` = masked .docx + keys .yaml + manifest; `unmask-file` = restored .docx + manifest with `statistics.unused_keys`. Never reintroduce `X-Unused-Keys` (Cyrillic PII in headers).

## Long text, prefilter, masker lifetime

- `get_masker()` is one masker **per thread** (`threading.local()`): natasha extractors hold mutable yargy state, not proven thread-safe. Each warmed thread pays ~110–170 MB once — keep `JOBS_CONCURRENCY` conservative. API startup warms `JOBS_CONCURRENCY * 2` CPU threads, and worker startup warms `JOBS_CONCURRENCY` job threads. Never build a `RuleBasedMasker` per request (tests do so deliberately).
- `windowed.py::iter_windows` yields bounded overlapping windows aligned to structural boundaries, never cutting a token; `_detect_long` spans are re-based to absolute offsets and exact boundary duplicates removed before `_merge_spans`; `checkpoint` runs between windows. Below `min_chars`, a single window preserves the old behavior.
- `_find_addresses` feeds `AddrExtractor` only sentences with an anchored address marker (abbreviation dots are not sentence ends). `_ADDRESS_MARKER` accepts qualifiers such as `адрес регистрации:` so the explicit context path restores the complete house/apartment span when Natasha splits it. For address-labelled values, truncate both Natasha spans and the explicit line span before a recognized configured legal-form prefix; this keeps a following organization out of `[ADDRESS]`. Also truncate before the next labelled field (`СНИЛС`, `паспорт`, phone, email, ИНН, …) or legal prose (`(далее …`, `с другой стороны`, `вместе именуемые`): a DOCX paragraph has no `\n`, so the explicit-line regex otherwise captures the whole paragraph after `адрес регистрации:`. Whole-document address detection caused the recorded 92.8 s / 7.3 GB baseline — see `docs/PERFORMANCE.md`.
- OOXML containers call `detect(text, prefilter=True)`: cheap per-detector preconditions skip impossible detectors but can never suppress `always_mask`. `_suspicious_positions` is a bounded `lru_cache(256)`.

## Required tests

`test_rule_based.py`, `test_keys_v2.py`, `test_config.py`, `test_docx.py`, `test_ooxml.py`,
`test_windowed.py`, `test_mask_file.py`, `test_unmask.py` (plus `test_mask.py`,
`test_mapping.py`, `test_labels_api.py`, `test_docx_validation.py`). Offline/deterministic,
`filterwarnings=error`, ≥80% branch coverage in CI. Synthetic OPC fixtures, mask→keys→unmask
round-trips and sync/job manifest parity live in `test_ooxml.py`.

## DOCX review and optional amount detector

- `/api/review-file`, `/api/review-selection`, `/api/review-search` and `/api/apply-review` are a separate synchronous flow;
  they preserve the legacy `/mask-file` and `/unmask-file` contracts. Review
  locators carry OPC part/container coordinates and per-text-node slices.
  Manual selection must exactly match one unique OOXML paragraph; apply
  revalidates accepted ranges against the uploaded original bytes.
- Interactive DOCX/XLSX review creates one opaque source session in the private
  `jobs-data/review-sessions` spool, uses `JOBS_TTL_SECONDS` as an inactivity
  TTL, and reuses it for subsequent operations. Do not put document contents,
  filenames, keys or decisions in session metadata, PostgreSQL, Valkey or logs.
  Legacy direct-file endpoints remain supported. The worker sweeps expired
  session files; keep the directory on the same private jobs volume.
- Manual document search casefold-matches every editable text container and
  returns the exact original spelling and structural locator for each hit.
  Keep the 10,000-result cap and never log query or matched text.
- XLSX text search scans editable cell values server-side from the private review
  session, including hidden worksheets, and returns exact cell coordinates and
  Unicode offsets. Skip formula cells, cap results at 10,000, and never log the
  query or matched values. Keep legacy file-upload callers compatible.
- Review is bounded by the existing sync DOCX limits. Do not log proposal text,
  file content, or decisions. Export strips revision/comment history and
  other document-property text before building the existing compatible archive.
  Author/last-editor fields are protected separately by `core_metadata.py`; see
  `docs/CORE_METADATA.md`. Always pass the complete own YAML into Office restore;
  a placeholder map alone cannot recover bound metadata.
  Large review jobs report monotonic progress from main-document paragraph
  traversal; keep the synchronous proposal response unchanged.
- `amount` is an opt-in DOCX review detector only (`include_amounts=True`);
  ordinary masking remains unchanged. It parses explicit currency values and
  bounded Russian cardinal phrases, exposes exact numeric replacement slices,
  and uses simple unmerged table headings for context. Keep ambiguity visible
  for operator review; never infer confidence or a substitute amount. Export
  compares each rewritten source container to the exact expected serialized
  replacement result; do not use aggregate `.count()` as location proof.
  Automatic decisions require the complete recomputed range set; manual ones
  use the exact whole span without stale ranges. See `docs/DOCX_MONEY_REVIEW.md`. XLSX detection/review and explicit opt-in export use the separate
  source-bound contract in `docs/XLSX_MONEY_EXPORT.md`. Keep `amount` in the canonical label catalogue
  and regenerate the frontend catalogue with `bun run --cwd front gen:labels`.
- `snils` matches eleven ASCII digits with optional single spaces, tabs,
  non-breaking/narrow non-breaking spaces, or hyphens between digits. It runs
  before phone detection and masks every format match regardless of checksum.
  Review proposals expose `checksum_valid` as a separate FNS control-number
  check; a valid checksum is not proof of issuance. Never use it to suppress masking.
- `passport_ru` uses the same pattern in its prefilter and provider. Keep the
  series and labelled number in one span, including separators split across
  OOXML runs. See [passport formats](../../../docs/MASKING_CONFIGURATION.md#паспорт-рф).
- `bank_details` requires a matching signature for every format: БИК/КПП nine
  digits, ИНН ten or twelve, account 20, and card 13–19. Account/card spacing
  and hyphens are preserved. Review exposes the subtype via `detail_kind`; no
  Luhn or probability claim is made. Keep the provider before phone handling
  so explicitly labelled card values retain the bank-details category.

## DOCX follow-up guards

Do not infer amount columns from physical cell indexes when Word rows use
`gridBefore`/`gridAfter`: skip shifted data rows, or the whole heading inference
when its first row is shifted. See `docs/DOCX_MONEY_REVIEW.md`.
`review_ranges.py` uses Python 3.15 grapheme segments over the complete source
paragraph. Compute its boundary set once per export container and reuse it for
all accepted card and mask-range checks, including flags/modifiers across runs.

## XLSX money review boundary

`xlsx_money.py` supplements the already-loaded openpyxl workbook with exact
OOXML numeric lexemes and formula/cache metadata. Monetary review remains
separate from ordinary entity decisions/assignments. Its accepted export path
is the validated opt-in flow in `docs/XLSX_MONEY_EXPORT.md`; the earlier
read-only phase and detection limits are in `docs/XLSX_MONEY_REVIEW.md`.
Do not change DOCX coordinates for this feature.
Formula ownership must include declared array/dataTable ranges, not just cells
with an explicit `<f>`; the canonical range/cache rules are in that document.

## XLSX monetary export

- Keep `money_review` separate from ordinary entity decisions. Recompute the
  complete source-bound candidate set on export; no client-supplied values or
  coordinates are trusted. New-file UI opt-in is off. No accepted money keeps
  the legacy exporter unchanged.
- `xlsx_money_package.py` owns reversible OPC edits and conservative dependency
  refusals; `xlsx_money_formulas.py` is a bounded arithmetic subset, never an
  Excel engine. Preserve independent chart parts. See
  `docs/XLSX_MONEY_EXPORT.md` for the canonical support/refusal table and
  recovery binding; do not duplicate that schema here.
- Run the monetary export/full-cycle tests plus the original XLSX and DOCX
  suites. Use only synthetic fixtures, including saved chart caches.

## Attribute selection and independent variants

`review_types.py` owns format policy/routed providers/analysis identity;
`variant_keys.py` binds exact selective downloads to separate keys. Preserve
legacy omission, reject explicit empty/unknown sets, validate active manual
and export types on the original. Do not expand the accepted chart undo patch
or embed it in XLSX. Canonical contract: `docs/REVIEW_TYPE_SELECTION.md`.

Manual XLSX amounts use `xlsx_manual_money.py` and the existing monetary export
validator; never route them through legacy assignments. Source binding, range
validation and formula ownership are specified in `docs/XLSX_MONEY_EXPORT.md`.

Operator selection presets in `profiles.py` are distinct from the removed
configurable detector profiles: they project the existing selected-type policy,
never mutate a masker and never change legacy YAML keys. Optional snapshots are
validated before analysis and copied into private results; export still validates
the actual source-bound type set. See `docs/MASKING_PROFILES.md`.

## Confidential review boundary

Source sessions and cached review metadata are owner scoped. Keep exact source
text and offset rules unchanged when hardening transport or sanitizing previews.
Validation rejects active HTML parts; canonical access/retention rules live in
`docs/SECURITY.md`. Never log private configuration values on validation failure.

## RTF pilot admission

`rtf_input.py` keeps contextual fail-closed admission and an independent bounded
field scanner. Preserve the raising validation wrapper; a result API must never
turn ignored failures into conversion. Policy and verification contract:
`docs/RTF_POLICY.md`.

### Word RTF defaults

Keep the bounded whole-group checks in `rtf_input._default_end` before conversion.
Never skip arbitrary starred destinations. Preserve token boundaries and the raw
original for recovery. See `docs/RTF_POLICY.md` and `back/tests/test_word_rtf.py`.

Stage 1 extracts static properties only inside the confined child. Never expose
names or values to the converter or logs. Keep the independent datastore check
and Unicode projection checks in place. The extension protocols grant no admission.
Run `tests/test_rtf_stage1.py` and the real Office runner/browser round trip.

Stage 1 admits only the pinned theme/map digests, exact font PANOSE, empty
datastore envelopes, paired Unicode projections and bounded static properties.
Keep active content blocked. The property and alternative grammars are anchored
at the current offset and capped at 32 KiB. Preserve possessive quantifiers and
disjoint delimiters when editing these patterns.

Stage 2 replaces bounded private runs before conversion, including complete
insertions and deletions. Do not copy their values to logs, preview or review
proposals. Reject ambiguous ranges. Compare both table geometry and cell text
in `office/rtf_tables.py`. Preserve the exact encrypted original, and test the
intermediate DOCX as well as export and recovery. See `docs/RTF_POLICY.md`.

RTF inline rasters use the closed Stage 3 grammar in rtf_picture.py.
Never decode in admission. Only the isolated Office child may run RGB OCR
after the whole document passes both barriers. Keep the opaque projection
independent of recognition confidence. See docs/RTF_POLICY.md.

Direct CPU processing and Office package parsing in the legacy router share
the parallel admission budget when enabled. Keep the reservation inside the
synchronous callable so an HTTP disconnect cannot release a running thread's
capacity. The original IO and CPU executor limits still apply.
