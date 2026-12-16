# Confirmed Office documents and exact-original recovery (local acceptance)

This feature is unreleased and disabled by default. It does not change the
legacy Word/Excel/PDF routes when its flags are off. Do not enable a stage
before its independent acceptance and infrastructure checks pass.

## Flags and deployment prerequisites

`OFFICE_CONFIRMATION` and `ORIGINAL_RECOVERY` enable the new server-owned
review and recovery flow together. `OFFICE_BATCH`, `RTF_IMPORT`, and
`XLSM_IMPORT` are separate opt-ins requiring that foundation. The common Office
picker reads RTF and XLSM support from the server when Office stages are
enabled. Legacy Basic entry retains its existing public build flags. The
server enforces the format flags on every upload.

The versioned processing profiles and enhanced worker overlay are documented
in [PROCESSING_PROFILES.ru.md](PROCESSING_PROFILES.ru.md).

An Office worker uses the existing PostgreSQL jobs queue, migrations 0009 and
0010, and a private shared spool. One Office-family job can run at a time per
queue lane. Ordinary jobs can still be claimed. The parser is a separate credential-free
Linux service reached through `OFFICE_RUNNER_SOCKET`, not a second durable
queue. It runs one child per request with Landlock ABI >= 6, seccomp, private
scratch, no sockets, a sanitized environment and bounded process-family
wall time/RSS/CPU/disk. Missing isolation fails closed. Never mount database
credentials, application dotenv, recovery master keys or the Docker socket
into the parser container. Host MIME files are deliberately excluded;
openpyxl receives only standard-library MIME defaults.

`infra/Dockerfile.office` pins LibreOffice 26.8.2.2 by publisher archive hashes
and source build ID. LibreOfficeKit performs one conversion with macro
execution and external updates disabled. The desktop IPC launcher is not used.
The one-shot RTF child closes its output files and exits directly instead of
unloading a live C++ runtime during Python teardown. The supervisor kills
remaining descendants. No converter is downloaded during document processing.

## Server authority and artifacts

The private ledger stores owner IDs, opaque IDs, revisions, hashes, versions,
job references, fixed status/error codes and timestamps. Original names,
document contents and decisions are private files, never database columns,
logs, URLs or browser storage. Every document, batch, preview, result and key
request verifies the current authenticated owner and absolute expiry.

Confirmation binds the immutable admitted source, complete decisions,
masking configuration/engine and converter versions. Only the successful
current fenced confirmation job may publish the already checked artifact.
Printing fetches the same owner-checked confirmed result and renders only those
bytes in a separate print frame. The source review DOM is never printed. The
single-document ZIP and the new numbered package contain sensitive recovery
keys. The legacy batch result ZIP remains key-free. Spreadsheet source preview uses the existing
viewer with a visible work area and without inactive result/key tabs.

The XLSX/XLSM review scopes proposals and manual selections to the active
worksheet. Bulk accept applies pending proposals on that worksheet or across
the workbook in one revisioned edit, preserving prior accepts and rejections.
An individual automatic decision applies to exact matches of the same label
and text throughout the workbook. Accepted groups remain accessible from the
stack. The selected cell shows all detected ranges inline. Boundaries can be
corrected in that cell as a separately validated manual mask.
The operator confirms the whole document separately to start export validation.

Word and converted RTF show the accepted stack above the current suggestion.
Selecting an entry opens its source highlight. Exact matches of an automatic
proposal share a decision within the same data type. Monetary occurrences and
manual marks keep individual decisions. An operator can adjust the bounds of
one occurrence within an editable paragraph. The manual replacement preserves
the decisions on other occurrences and supersedes the original overlapping mask.
“Принять всё” accepts pending proposals in one saved revision and preserves
earlier rejections and manual edits.

Document and batch snapshots expose the active job phase and coarse progress.
Batch lists read child summaries without loading their full review payloads.
The UI uses indeterminate progress for steps without a measured percentage.
Manual review waits for the operator; only a verified export is ready.

`POST /api/office/restore-batch-progress` streams JSON progress lines with the
numbered archive member and its phase. A terminal `result` line precedes the
binary ZIP only after all pairs succeed. Errors identify the numbered pair and
end without archive bytes. Replacing a key changes only the local draft and the
next attempt validates all pairs again. `/restore-batch` keeps its ZIP response.

The download route never regenerates a file. A decision edit increments the
revision and revokes confirmation, including in-flight old confirmations.
Direct generic-job result downloads are blocked for internal review,
confirmation and batch jobs. A no-match document requires its own explicit
confirmation; acceptance of individual proposals never confirms a document.

All stages expire **2 hours after upload**, not after their last access.
Migration 0011 caps existing records at the earlier of the stored deadline
and upload plus two hours. Rollback never extends access. Read checks and
worker cleanup both use the database clock. A healthy idle worker sweeps at
most every 60 seconds. In-flight work, an outage or a busy worker can delay
physical deletion. Monitor cleanup and keep Office processing enabled until
its outstanding data is purged. Batch children inherit the parent's earlier deadline. Delete-now revokes
access first, requests cancellation, and reports pending deletion until an
active worker acknowledges. Physical deletion is asynchronous on cancellation;
closing a tab does not delete anything immediately. An opaque expired ledger
row is not document content. Opaque lock files can remain after content cleanup.

## Exact-original key

The downloadable UTF-8 YAML is a JSON subset. New RTF exports use portable
version 2 of `kashtanka-original-recovery`. Without configured legacy key files,
confirmed DOCX and spreadsheets also use v2. The exact masked bytes are HKDF
input, the YAML contains fresh random salt (share), nonce and AES-256-GCM
ciphertext of the original. The result digest, format, version, kind, cipher
and KDF are authenticated as associated data. The original, mappings and a
server decryption key are absent from the outer header. Never substitute the
public result digest for the actual file in the KDF. No persistent server key
is needed for v2. Editing or resaving the result invalidates recovery.

The result is shareable, not a high-entropy secret. An attacker who can
reproduce it can use a stolen unprotected YAML. Protect the YAML like the
original and use a strong password. Whoever possesses the pair can also
construct a different pair. This is not a signature, malware scan or proof
of origin. Restore only trusted pairs. Restored bytes may include active
content, especially in XLSM, and must never be executed automatically.

Existing v1 capsules require the historical server keyring. For these deployments
include `infra/compose.office.legacy-keys.yaml` after the Office overlay, keep
both existing private volumes and backed-up key IDs. Do not initialize a new
keyring in place of a missing one. Configuring only one file or mismatched
copies fails startup. In this compatibility mode DOCX and Excel still issue
v1. RTF always issues v2. The classic value-only workflow is unchanged.

## Protection profiles and temporary storage

The header selects download protections. Basic defaults to plain files and
can encrypt both YAML and ZIP. Enhanced requires at least eight characters
for YAML, leaving the masked document readable in a normal ZIP. Strict mode
requires twelve characters and protects both ZIP entries and the YAML with
the same password. Separate masked downloads remain readable. The browser
wraps complete YAML bytes in `kashtanka-protected-yaml` v1 using Argon2id
(64 MiB, three iterations, one lane, random 16-byte salt) and AES-256-GCM
(fresh 12-byte IV). The password is requested per download, never transmitted
or saved by the app. A password-protected ZIP uses WinZip AES-256, stored
entries and neutral names. ZIP names and sizes are visible. Its password can
be tested against the ZIP independently of Argon2id. Prefer generated passwords.
Use an AES-capable archiver or upload the ZIP directly. Lost passwords cannot
be recovered. Send the password over a separate channel.

These are operator-selected browser export protections. They do not prevent
an authenticated caller from using raw API downloads. TLS, expiry and private
spool access remain necessary. Review files and unwrapped artifacts can remain
on the service until expiry or explicit deletion. No zero-retention claim.
Only files, not pasted encrypted YAML, trigger the password prompt.

Strict masking covers individual DOCX, XLSX and enabled RTF imports, plus UTF-8
TXT (1 MiB and the configured character limit). Uploaded TXT has the same
review in all three profiles. Basic detection uses POST /api/mask; enhanced
and strict use POST /api/office/strict-text with the raw UTF-8 body and the
bound isolated runner. The browser checks that the result and keys reproduce
the original spans, keeps the review in memory and gates the downloads on
explicit confirmation. The footer offers “Подтвердить документ” after the
last decision and then shows the document, YAML and ZIP actions there. The exported text uses the same keys format and makes
no guarantee of preserving original encoding or byte identity. Pasted text
and PDF-to-Office conversion do not use the protected TXT path. Include the optional
`infra/compose.office.strict.yaml` overlay and supervise `infra/office-once.sh`
on the host using the same project and volume. Start the supervisor first
to initialize the dedicated volume from the built Office image (100:101).
No Docker socket or credentials are mounted into the application or parser.
The optional multipart field `strict=1` is persisted with the review. Each
native operation, including confirmation, consumes a fresh one-use container
over a separate Unix socket. During container turnover the caller waits up to
10 seconds to connect to that same socket. It fails closed if the socket stays
unavailable. The caller never resends an operation after connecting.
Do not enable the strict overlay without the host supervisor.

For scanned PDF also include infra/compose.pdf.strict.yaml, build pdf-once
from the same backend Dockerfile and supervise infra/pdf-once.sh separately.
Both overlay services need their own empty volume with root owned by 100:101,
mode 0700. Verify ownership before using the stack. Never grant the parser
privileged access to initialize a volume. The OCR image shares the backend
Tesseract and language data. Send strict=1 for review and strict=true in the
export JSON. Each consumes a networkless single-use process tree, with a
separate socket and a fresh workspace. Ordinary review/export stays unchanged.
On this overlay every PDF restore uses the disposable runner since the pair
does not authenticate a user profile. The default PDF export stays irreversible.
The UI profile is a download and processing choice, not a server-side policy
for a hostile operator. Retrieval, unwrapping and capsule restoration are
not covered by the one-use Office parser guarantee.

Run `front/e2e/portable-pair.smoke.spec.ts` with `E2E_PORTABLE_PAIR=true`,
`AUTH_APP_ORIGIN`, `E2E_BASE_URL` and `E2E_OFFICE_FORMAT_FIXTURES` pointing
to the synthetic fixture directory on an isolated temporary-login stack.
Supply synthetic.rtf, synthetic.docx and synthetic.xlsx with a synthetic
email address, png.rtf and jpeg.rtf with a single image and an email in the body, plus horizontal.rtf, vertical.rtf and nested.rtf from test_rtf_stage2.cases. Set PDF_OCR_ACCEPTANCE_FILE for the three-page amounts scan.

Legacy YAML remains supported and restores values only; the UI states that
this is not byte-exact recovery. Existing opt-in PDF pixel keys retain their
separate canonical-raster contract; this Office stage does not silently
replace them or change irreversible PDF's default.

## Supported content and refusal matrix

| Format/part | Supported behavior | Refusal or limitation |
| --- | --- | --- |
| DOCX body, tables, headers/footers, visible inventoried XML | Existing detector/rewrite, visible proposals and source ranges | Unprocessed content, custom properties, images/objects and external relations refused; only validated pagination fields admitted |
| DOCX Custom XML | Strip conventional, unbound `customXml` parts and their package references from the isolated review copy. Preserve the Word content and retain the whole original in the exact-recovery pair | Refuse Word data bindings, visible dependencies on removed relationships and unsupported package references |
| Core author / last modified by | Reversible neutral labels and exact original capsule | Empty/missing values are not invented |
| DOCX comments/revisions/other properties | Existing sanitization is retained, accepted values independently checked in XML containers/attributes | A part that cannot be inventoried/reviewed is refused |
| RTF | Single section; cp1251, cp1252, UTF-8 and Unicode; paragraphs, lists, simple tables and verified Stage 2 grids, header/footer variants, supported metadata and masked private layers | Fields/INCLUDEPICTURE, pictures, objects, ambiguous private layers and multiple sections refused |
| RTF conversion | Independent source inventory compared to the same DOCX used in preview, detection and confirmation | Text, table-row/cell, list or header/footer mismatch refuses the entire file |
| XLSM VBA | Inventory before opening; remove VBA part, content type and relationship; output XLSX | Never execute VBA; exact original capsule retains original bytes |
| XLSX/XLSM values/styles/widths/hidden sheets | Preserve raw unaffected OPC parts; edit only selected cells and metadata | Unreviewable or unsupported content refuses the entire workbook |
| Formulas | Known function allowlist, bounded A1 ranges and global named ranges | External/dynamic/unknown functions, structured/3-D/shared/array formulas and local-scope names refused |
| Formula inputs | Inspect direct and named dependencies before replacement | A selected formula or referenced cell refuses export with sheet index and A1 address |
| Names/validation/conditional expressions | Preserve admitted parts, inspect embedded formulas | Whole-row/column and ambiguous/dynamic references refused |
| Comments, pivots, charts, shapes, images, ActiveX, XLM | Not supported in this strict new import stage | Refuse, do not silently flatten or discard |
| XLSB/DOC | Not supported | Refuse; do not infer support from extension |

For macro-free XLSX, the workbook content type may be declared in the explicit
workbook override or in the XML extension default. Both forms pass the same
Office part and relationship allowlist.

Preview and manual ranges refer to the immutable admitted source. Manual
selection shows the selected fragment and requires an explicit Add-mask
action. Proposal decisions are stored on the server. Export independently
searches XML text/containers, attributes and part names for accepted values;
unresolved remnants block export. ZIP comments, extra fields and source
timestamps are removed. A repeated accepted value outside the chosen location
can therefore cause conservative refusal rather than an incomplete success.
For XLSX/XLSM, a digit substring of an INN or SNILS is treated as incidental
only inside an unchanged, whole 16-digit OMS number or 20-digit bank account
in a matching named column. This applies only to ordinary cell text. For a
shared string every reference must qualify. Edited cells must contain the
expected masked text, and attributes, formula caches and other XML are still
checked for accepted values. Retrying an XLSX/XLSM residual-value confirmation
reuses the same saved decisions and revision.

## Batch ZIP

Office accepts a ZIP or up to 20 directly selected DOCX, XLSX, RTF and XLSM
files, with the RTF and XLSM flags enforced by the runner. The browser packs
direct selections into the same bounded import ZIP. The batch shows the
detected kind and the result format. RTF exports DOCX and XLSM exports XLSX
without VBA, while the exact-original keys restore the original format.

The package export requires an explicit selection of confirmed documents.
It emits flat indexed pairs as `document-NNN.docx|xlsx` and
`document-NNN.yaml`. The download flow applies the active password policy
to every key and, for a password-protected archive, to every ZIP entry.
The common recovery picker identifies this package and shows the original
formats. The backend authenticates every exact-original pair before it
publishes one ZIP with all restored files. A failure identifies the indexed
document and publishes no ZIP. Package input and total expanded entries
are capped at 100 MiB. See [shared recovery upload](RECOVERY_UPLOAD.md).

One bounded picker/drop handler admits at most 20 entries, a 20 MiB ZIP,
25 MiB per entry, and 100 MiB of **actual** inflated bytes. Safe paths,
Unicode/case duplicate detection, links, encrypted entries and nested archives
are checked. The Office Open XML container of DOCX, XLSX and XLSM receives
its own document checks. CP866 names are decoded for UI only.
OS metadata entries are skipped but still count toward limits.

The PostgreSQL inventory job produces a private manifest. Child IDs are
persisted before row creation to make reconciliation crash-idempotent. Explicit
selection starts individual reviews; one document's failure does not confirm
or fail another. Reload lists server state. The legacy result endpoint returns
only current confirmed DOCX or XLSX results with numbered names. It omits
originals, keys, original member names and archive comments. Single-document
keys remain available through the existing individual download.

## Acceptance status

The three security profiles share the Office upload, review and delivery
screens. Word and Excel use their format-specific document viewers in that
layout. The batch workspace is a separate action in masking. Demasking shares
one picker for a document and YAML or a ZIP, with a preview of the selected
Word/Excel document and the restored result. Format flags and explicit review
confirmation still apply.

Server-confirmed Excel review currently accepts at most 10,000 nonempty
worksheet cells per workbook, including formulas. This applies to workbooks
uploaded directly or selected from a ZIP in all three profiles. See
[Performance](PERFORMANCE.md) for a 30-session measurement near this limit.

The local corpus includes an Apple text export and independently constructed
cp1251/Unicode, table, list and header-variant RTF inputs. Five synthetic macOS Word
16.112.1 exports passed the bounded Stage 1 profile. See [RTF policy](RTF_POLICY.md)
for exact reviewed defaults, private property masking, Unicode alternatives and
custom XML refusals. Keep production enablement separate from corpus verification.

Record exact commands, synthetic fixtures, actual downloads, failures, skips,
coverage and remaining risks in the task report. Present fixed Russian refusal
reasons for unsupported content, conversion mismatch, isolation failure or
resource limits; never display raw parser messages. Crypto/adapter unit tests do
not replace native Linux or browser acceptance. A generic spreadsheet library
opening is not evidence that Microsoft Excel opens without repair. Detector
misses must be measured independently from accepted-value leak checks; no
claim of complete detection follows from this pipeline.

The refined bounded RTF admission, independent field/link barriers, structural
verification and intentional Word-export refusals are specified in
[RTF policy](RTF_POLICY.md). This is a conservative subset, not blanket editor support.

### Обзор выгрузки

После подтверждения отдельного Office-документа открывается «Готовые документы».
Кнопка «Документы» в шапке возвращает к обзору. Список использует активные
документы текущей сессии, включая дочерние документы ZIP-пакетов. Строка открывает
маскированный результат или предлагает продолжить проверку. Размер «Занято в
Office» суммирует файлы активных Office-проверок: оригиналы, артефакты проверки,
замаскированные файлы и ключи. Размер не включает глобальные задания и очереди.

«Отправить» открывает черновик письма и скачивает только замаскированный файл
для ручного вложения. «Распечатать» печатает подтверждённый результат. YAML и
ZIP-комплект выдаются отдельно через действующий профиль защиты. Текущий PDF
отображается на том же экране из открытого режима проверки. Для PDF кнопка печати
открывает замаскированный файл в браузерном просмотрщике. Пакетное удаление
относится к Office. При удалении активной проверки доступ закрывается сразу, а
содержимое очищается после подтверждённой отмены задания.


For native DOCX, complete Word `PAGE` and `NUMPAGES` fields in linked headers
and footers are preserved. The allowed complex form is one local paragraph
with a start, a bare instruction or its `MERGEFORMAT` switch, a separator,
a decimal cache and an end. The engine checks the output field structure
again alongside the accepted-value check. Other Word fields and malformed
field records are refused. RTF field admission uses its existing rules.

## Очередь обработки оператора

В режиме «Маскировка» откройте «Документы» → «Очередь обработки» → «Добавить задания».
После выбора файлов подтвердите параметры поиска для каждого файла. Сервер
закрепляет выбранный профиль ИБ при загрузке. Смена профиля для следующих
файлов не переносит уже принятые задания в другую очередь.

Список показывает задания текущего оператора, фактические этапы, срок хранения
и доступные действия. Можно открыть любое готовое задание на рецензию, пока
сервер обрабатывает остальные. DOCX, XLSX, XLSM и RTF открываются в действующем
редакторе Office. ZIP сначала проходит инвентаризацию. В карточке пакета оператор
выбирает файлы для анализа и видит состояние каждого из них. Выдача Office и
пакета по-прежнему требует подтверждения. TXT остаётся в существующем редакторе.

PDF из очереди открывается по сохранённому заданию без повторной загрузки и OCR.
Черновик рецензии PDF сохраняется при переключении между заданиями в открытой
вкладке. После перезагрузки доступен исходный результат OCR до его истечения.
Отмена действует на выбранный ожидающий или выполняющийся PDF. Параллельность
PDF остаётся равной одному заданию на все профили. Office может обрабатываться
при наличии свободного обработчика. Ёмкость очереди и сроки хранения задаёт
текущая конфигурация серверных заданий.

### Compact operator queue B

The existing Documents queue presents Office, PDF and ZIP in fixed desktop
columns with a persistent details panel. Narrow layouts use compact rows and a
Drawer. Search, format/profile filters and urgency affect presentation only.
Active totals include queued work. Urgency means a server expiry within fifteen
minutes; missing deadlines are not inferred. No ETA or queue position is shown.
Only measured PDF progress is numeric. Office and ZIP processing remain stage
annotations or indeterminate indicators. Confirmed Office rows open the existing
document delivery screen; ZIP actions remain inside the package workspace.
The upload dialog preserves admission validation and per-file profile setup.
Deletion still requires the existing confirmation and server queue endpoint.

Queue rows use an accessible HeroUI ProgressBar for running work: measured
values include a percentage; unknown progress is indeterminate. Non-running
and expired rows show no percentage or progress indicator.

Queue-wide clearing is available through «Действия очереди» → «Очистить очередь».
The neutral menu entry opens the existing explicit destructive confirmation.
Cancelling that dialog sends no removal request; document deletion stays secondary.

При добавлении нескольких файлов кнопка «Применить ко всем документам очереди»
проверяет выбранные категории для всех форматов и запускает анализ ожидающих
файлов. Профиль ИБ остаётся привязан к каждому файлу. Находки проверяются
отдельно. При сбое загрузки уже добавленные файлы остаются в очереди, остальные
можно отправить повторно.

На экране «Настройка анализа» профиль ИБ показан рядом с текущим файлом.
«Назначение анализа» задаёт начальный набор категорий поиска. Ручные изменения
видны рядом с выбранным профилем. Можно начать анализ текущего файла или
применить настройки ко всем ещё не отправленным файлам. На маленьком экране
прокручивается весь диалог.
