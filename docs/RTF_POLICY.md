# Bounded RTF contract

This opt-in pilot is not a general RTF reader. It preserves the existing Office
confirmation/recovery authority and the single isolated LibreOffice conversion.
Unknown, opaque and active content is refused without partial output.

## Что считается поддерживаемым RTF

Поддерживается проверенный текстовый поднабор RTF, а не любой файл с расширением
`.rtf`. Файл должен пройти admission, независимый scanner и сверку конвертации.

| Пример | Поддержка |
|---|---|
| Обычный текст, кириллица cp1251/Unicode, простое форматирование | Да, в пределах лимитов и поддерживаемой структуры |
| Простая таблица без объединений/вложений, default/even/first колонтитулы | Да, при сохранении абзацев, строк, ячеек и привязок после конвертации |
| Проверенный минимальный экспорт LibreOffice, текстовый экспорт Apple | Да; это не гарантия совместимости со всеми версиями редактора |
| Две проверенные темы Word, одна проверенная схема цветов и пустой `datastore` | Да, только при точном соответствии описанному ниже профилю |
| Другие темы, непустой `datastore`, картинки/OLE/binary | Нет, фиксированный отказ без частичного результата |
| Объединения по горизонтали или вертикали, вложенная таблица второго уровня | Да, для проверяемой прямоугольной сетки в основном тексте |
| Скрытый текст, вставки, удаления и комментарии | Простые группы заменяются метками целиком до конвертации. Остальные получают отказ |
| Поля, непривязанные диапазоны, несогласованные альтернативы и связанные свойства | Нет. Сохраните поддерживаемую копию в DOCX |
| Произвольный обычный Word-RTF | Не гарантируется: Word часто добавляет неподдерживаемые служебные группы |

Проверенный Microsoft Word для macOS 16.112.1 при обычном сохранении в RTF
добавляет `themedata`, `datastore` и `colorschememapping`. Эти группы присутствовали
во всех пяти синтетических экспортах, в том числе из DOCX без `customXml`.
Эти пять экспортов прошли локальный цикл после добавления точного распознавания
служебных групп. Это проверка конкретных образцов. Изменённые темы, произвольный
XML и неподтверждённые варианты `upr/ud` остаются за границей пилота. Для таких файлов
сохраните документ в Word **в формате DOCX** и загрузите его.
При отказе из-за непрозрачной группы интерфейс объясняет, как загрузить DOCX.
Частичный файл не выдаётся. Поддержка произвольного Word-RTF не заявляется.

Историческая матрица разбора конструкций и последующие уточнения:
[RTF-DESTINATION-MATRIX.ru.md](RTF-DESTINATION-MATRIX.ru.md).
Матрица не разрешает дополнительные конструкции; текущая политика описана здесь
и закреплена тестами. Признак «валидный по стандарту» не означает «поддерживаемый».

`RTF_IMPORT` — серверный opt-in, по умолчанию выключен; требует включённых
`OFFICE_CONFIRMATION` и `ORIGINAL_RECOVERY`. При выключенном импорте RTF получает
`rtf_disabled`, а существующий явный DOCX API продолжает работать. Ошибка нового
RTF-пути не вызывает старый обработчик. Отзыв флага до выполнения задания также
запрещает обработку. Это не запрет явного использования старого DOCX API.

## Переносимое восстановление

Для новых RTF нужны неизменённый замаскированный DOCX и его YAML. Их можно
скачать отдельно или одним ZIP. Для защищённого комплекта дополнительно нужен
пароль. Совместимая установка восстанавливает байты RTF без учётной записи
отправителя и его серверного ключа. Прежние ключи версии 1 сохраняют прежнюю
зависимость. Временное хранение при обработке и границы защиты описаны в
[Office stages](OFFICE_STAGES.md#protection-profiles-and-temporary-storage).

## Admission and independent barriers

`masking/rtf_input.py` classifies groups in context. A group starting with ordinary
formatting inherits its text destination; it is not automatically an unknown
destination. Scalar settings and destination controls remain distinct. Only the closed Stage 2 layer grammar below
may consume protected text. Unknown starred destinations, all fields, unsupported media,
binary/object payloads and unrecognized revision or hidden controls are refused.
The Word theme and font compatibility exceptions are bounded, whole-group matches in
`_default_end`. At document depth only, two reviewed theme archives and one
color mapping are identified by SHA-256 of decoded hex. An empty datastore or a proven empty XML envelope
is recognized under the rules below. No runtime unpacking is performed. Other reviewed defaults in `_FIXED` match by whole-group digest
after removing CR/LF. The scan window is 32768 bytes. PANOSE must be exactly
20 hex digits inside the font table. Each recognized group becomes `{}` in the
conversion input to preserve token boundaries. The encrypted original remains
byte-exact. Review new defaults independently before pinning further digests.
Regression evidence is in `back/tests/test_word_rtf.py`.

`preflight_rtf` returns a bounded result. The public `validate_rtf_input` wrapper
continues raising fixed errors, so existing callers cannot ignore `ok=False`.
Early refusal never runs inventory or the converter. Diagnostics use finite names;
arbitrary input control names become `unknown`. A null text-observation means the
payload was not inspected; it must not be reported as text-free. Depth, offset and
starred state are safe structural observations, not document contents.

`scan_rtf_for_external_fields` is a second bounded lexical pass independent of
admission policies. It decodes only enough instruction text to emit a finite enum;
URLs, paths and full instructions are never returned. Literal mentions and escaped
control words are not fields. It skips exact bounded `binN` payloads structurally,
without allocating a payload buffer. That does not admit binary input. Scan failure
is `complete=False`, never a successful empty finding list. Every actual field,
including an unknown instruction, is refused before conversion.

`office/docx.py::scan_docx_for_external_links` reads bounded ZIP/XML, without an
Office renderer, DTD, entities or network. It identifies external relationships
and relationship-link attributes by namespace URI, including aliased prefixes.
Descriptors contain finite part kinds and attribute names, never URLs, arbitrary
ZIP names or relationship values. Malformed input and finding overflow fail closed.
The raw converter output is scanned before metadata installation/normalization.
RTF is the only converter input here; uploaded DOCX is not converted through LO.

## Supported text and refused metadata containers

The current limits remain 8 MiB RTF, 128 nested groups and 500000 structural tokens.
Unicode fallback counts are scoped, default to 1 and are bounded to 0..16. Escaped
characters/control words count as units; raw group boundaries terminate fallback.
Document encodings remain cp1251, cp1252 and UTF-8. Scoped font selectors
use the explicit charset map in `office/rtf.py` for legacy bytes, with `\plain`
resetting the font. Ambiguous text cannot pass a mismatching inventory. Unicode
alternatives are limited to paired plain runs and Word info properties.
The ANSI branch must match the Unicode branch's ASCII projection byte for byte,
including one underscore or question mark per non-ASCII printable BMP unit.
Metadata destinations must agree. Nested controls and divergent versions fail.
Only the validated Unicode run enters inventory and conversion.

Known numeric revision IDs and no-text style/math settings may be ignored as
formatting. A setting group containing literal/escaped/Unicode text is refused.
`latentstyles` can contain textual style names; it is not universally text-free.
Namespace/file/property tables are not added to a blanket skip list. Font tables
retain only the existing documented subset; unknown font descriptors are refused.

Finite paragraph/document/section layout properties observed in the minimal
LibreOffice export are admitted only in their documented text/style or document
contexts; they cannot authorize controls inside font or metadata destinations.
### Stage 1 private metadata

RTF 1.9.1 sections *User-Defined Document Properties* and *Custom XML Data
Properties* define the wire shapes. One starred root-level `userprops` is bounded
to 32 KiB and 64 distinct static properties. Types 3 (signed int32), 5 (bounded
decimal), 11 (boolean), 30 (plain text) and 64 (ISO calendar date) are accepted
only in the tested grammar. No links, expressions, unknown types or nested runs.
Both names and values are private irrespective of detector selection. Only
positional markers enter the intermediate DOCX description. Conversion checks
those markers. Existing DOCX sanitization clears the description at confirmation.
Exact restoration uses the original encrypted capsule, never a reconstruction
from the description. No API, YAML or engine identity change.

The confined child checks datastore separately in `rtf_metadata.empty_datastore`.
For raw UTF-8 or hex XML, only a lexical and structural match to an empty
`root` or `datastore` element is admitted. No attributes, arbitrary tag names,
children, text, namespaces, declarations, entities or external references.
Anything else is treated as potentially private and refused before conversion.
OLE-flattened stores are never opened. Tests are in `test_rtf_stage1.py`.

### Stage 2 structural and private layers

The existing conversion still runs once. Source and converted tables are
checked independently using `CellSpan` coordinates and `TextLayer` content.
The complex grid profile supports one top-level body table with stable
increasing cell boundaries, 128 columns, 1024 rows and up to 4096 outer
layers. Ordinary documents without complex controls retain the simple path.

- Horizontal `clmgf/clmrg` maps to DOCX gridSpan. Vertical `clvmgf/clvmrg`
  maps to vMerge with matching widths. Continuations must be empty. Dangling
  starts, mixed merge controls on one cell, shifted boundaries and silent
  flattening of a grid refuse the document.
- An unmerged parent row may contain a rectangular second-level table in
  each cell. The supported grammar uses `itap2`, `nestcell` and a starred
  `nesttableprops` containing trowd, itap2, positive cell boundaries and
  nestrow. Child rows are bound to their parent coordinates and preceding
  text. The child layer budget is 4096 including prefix records. Merges in
  child tables and deeper nesting are unsupported.
- A plain `{\v ...}` or `{\webhidden ...}` group, a matched inline on/off pair
  and a plain starred `{\*\annotation ...}` in body text are replaced with a
  fixed type and ordinal. After a single root `revisions` switch, explicit
  `revised` and `deleted` groups may carry numeric revauth then revdttm.
  Both insertion and deletion are fully masked. No user decision is needed
  to remove these values. The exported DOCX is not an accept/reject view.
- Protected runs use the scalar grammar with bounded Unicode and hex
  escapes, at most 32 KiB per run and 2048 runs per document. Nested
  controls, author tables, complex comment ranges, mstart/mstop, unpaired
  toggles and standalone revision attribution fail closed. Only safe labels
  enter conversion. Original markup and private values remain recoverable
  through the authenticated encrypted original in the portable v2 format.
  See `back/tests/test_rtf_stage2.py`. Static user property rules are unchanged.

### Stage 3 boundary

The body accepts a closed subset of hex \pict groups, optionally inside
{\*\shppict ...}. Only 8-bit noninterlaced grayscale/RGB PNG (IHDR, IDAT,
IEND with CRC and bounded scanline expansion) and single-scan baseline
grayscale/RGB JPEG with optional plain JFIF are supported. Alpha, EXIF,
progressive scans, alternate nonshppict, arbitrary nested groups and binary
streams are refused. Bounds are four images, 2 MiB compressed per image,
4096 per side, 4 million pixels each and 8 million pixels per document.
RTF display dimensions do not control allocation.

The isolated Office child finishes admission, independent field scanning and
inventory before any decoder or OCR call. RasterOCR receives only RGB bytes
and dimensions. The local PDF Tesseract helper runs with rus+eng, PSM 6 and
an eight-second timeout per picture in the private job workspace. Any failure
aborts conversion. Recognized words are ephemeral and capped at 32768
characters per picture. Neither recognized text nor pixels enter LibreOffice,
logs, review proposals or exported DOCX. Each picture is unconditionally
replaced with [RTF_IMAGE_N], including when OCR finds nothing. Selective blur and region-based redaction are not implemented.
The entire image is removed to prevent disclosure of any pixels, including
identifiers missed by OCR. CI builds the Office image on Linux x86_64 and
checks both language packs using synthetic RGB in a networkless container. Exact recovery uses the portable v2 encrypted original capsule.
OLE, macros, dynamic fields and binary streams remain permanently blocked.
See back/tests/test_rtf_stage3.py.

Known footnote separator destinations are inventoried separately. Only recognized
formatting and anchoring controls are admitted, without text or unexpected groups.
An anchor outside its separator destination is refused. Actual footnotes/endnotes
and tables in headers or footers remain outside this contract.

## Independent conversion verification

Source inventory retains ordered body paragraph and table-row blocks, individual
cell text and typed header/footer paragraph sequences. The converted XML inventory
reads line breaks/tabs as text, compares each row/cell and preserves paragraph vs
inline-break distinctions. Moving a value to an adjacent cell or merging two
paragraphs is a mismatch even if flattened text and dimensions are unchanged.
Header/footer default/even/first bindings and paragraph boundaries are checked;
unexpected footnote/endnote text is refused. The last list paragraph need not have
an explicit final `par`. List counts and supported source metadata are compared.

Normalization is explicit: NFC and whitespace canonicalization within a paragraph
or cell; empty layout paragraphs are ignored. It never joins distinct nonempty
paragraphs/cells, reorders blocks, changes digits or tolerates missing words.
Detailed paragraph alignment is bounded to 5000 nonempty body paragraphs.
The existing `Inventory` type is extended instead of introducing a competing
second structure; `inventory_rtf` is its compatible alias. No style-identity or
pixel-identical Word layout claim follows from text/structure verification.

`verify_conversion_result` returns a detailed private result and a separate
`RedactedVerification`. The latter contains only fixed reasons, counts, integer
locations, typed header/footer keys and supported metadata field names. Full
metadata diffs are memory-only and excluded from repr; never serialize/log the
full result. The compatible raising `verify_conversion` wrapper prevents ignored
failure results. Verification never invokes the converter again.

The confirmation engine identity is bumped to `office-v4`; old confirmations cannot
be silently reused under the stronger policy. Existing recovery capsules retain
their original AEAD/hash contract; no source-relative patch format is introduced.

## LibreOffice and compatibility boundary

The pinned 26.8.2.2 binary remains inside the credential-free, no-network Linux
sandbox. Its fresh per-job profile explicitly sets MacroSecurityLevel,
DisableActiveContent and BlockUntrustedRefererLinks. The last property is present
in the installed schema and used by the upstream Gotenberg hardening fix. It is an
independent barrier, not a substitute for OS isolation or package inspection.
CVE-2026-55229 describes Gotenberg before 8.34.0; it is not evidence that a specific
LibreOffice version alone prevents all linked-resource loading.

Word exports outside the reviewed profile remain intentional refusals; saving a supported DOCX is the alternative. Absence of customXml in an
input DOCX does not guarantee its Word RTF export lacks datastore/themedata. Do not
claim compatibility with every editor, or enable the production flag based only
on synthetic subset acceptance.

References:
- [RTF 1.9.1 original Microsoft document, mirrored copy](https://github.com/Sicos1977/MSGReader/blob/master/_documentation_/Word2007RTFSpec9.docx).
  Its SHA-1 matches the [archived Microsoft Download Center](https://legacyupdate.net/download-center/download/10725/word-2007-rich-text-format-rtf-specification-version-1.9.1).
- [Gotenberg advisory](https://github.com/advisories/GHSA-2mrg-35hw-x3x9).
- [Gotenberg 8.34.0 hardening](https://github.com/gotenberg/gotenberg/releases/tag/v8.34.0).

Actual corpus, download, coverage and unverified editor cases belong in the local
acceptance report. No production deployment is authorized by this implementation.

## Ограничение воспроизведения CI-проверок

При локальном воспроизведении CI-проверки `actionlint 1.7.7` дополнительные
`shellcheck` и `pyflakes` осознанно отключены аргументами `-shellcheck= -pyflakes=`:
эти утилиты отсутствуют в доступном окружении проверки. Это не забытые проверки
и не их успешное прохождение. Сам actionlint, Ruff и ty проверяются отдельно.
Файл GitHub workflow не изменён и не содержит такого отключения; наличие утилит
и результат удалённого CI этим локальным прогоном не подтверждаются.
