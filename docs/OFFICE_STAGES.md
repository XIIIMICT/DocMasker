# Confirmed Office documents and exact-original recovery (local acceptance)

This feature is unreleased and disabled by default. It does not change the
legacy Word/Excel/PDF routes when its flags are off. Do not enable a stage
before its independent acceptance and infrastructure checks pass.

## Flags and deployment prerequisites

`OFFICE_CONFIRMATION` and `ORIGINAL_RECOVERY` enable the new server-owned
review and recovery flow together. `OFFICE_BATCH`, `RTF_IMPORT`, and
`XLSM_IMPORT` are separate opt-ins requiring that foundation. The RTF/XLSM
picker additions also require matching `NEXT_PUBLIC_RTF_IMPORT` and
`NEXT_PUBLIC_XLSM_IMPORT` build flags. Browser flags never grant server access.

An Office worker uses the existing PostgreSQL jobs queue, migrations 0009 and
0010, and a private shared spool. One Office-family job can run at a time;
ordinary jobs can still be claimed. The parser is a separate credential-free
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
single-document ZIP contains the sensitive recovery key and is labelled accordingly;
the batch ZIP remains key-free. Spreadsheet source preview uses the existing
viewer with a visible work area and without inactive result/key tabs.

The download route never regenerates a file. A decision edit increments the
revision and revokes confirmation, including in-flight old confirmations.
Direct generic-job result downloads are blocked for internal review,
confirmation and batch jobs. A no-match document requires its own explicit
confirmation; acceptance of individual proposals never confirms a document.

All stages expire **24 hours after upload**, not after their last access.
Batch children inherit the parent's earlier deadline. Delete-now revokes
access first, requests cancellation, and reports pending deletion until an
active worker acknowledges. Physical deletion is asynchronous on cancellation;
closing a tab does not delete anything immediately. An opaque expired ledger
row is not document content. Opaque lock files can remain after content cleanup.

## Exact-original key

The downloadable UTF-8 YAML uses a strict JSON subset with format
`kashtanka-original-recovery`, version 1. Its authenticated header contains
original/result SHA-256, format, length, mapping hash and engine/converter
versions. It contains the legacy replacement mapping and an AES-256-GCM
encrypted exact original, derived through HKDF-SHA256 with a fresh salt and
nonce. It is not a reconstruction from replacement labels.

Initialize `ORIGINAL_RECOVERY_KEY_FILE` and
`ORIGINAL_RECOVERY_BACKUP_FILE` explicitly with
`python -m src.office.key_admin --primary <private-file> --backup <private-file>`.
Both must be private regular files outside `JOBS_DIR`, distinct paths/inodes,
with identical keyrings. Startup refuses missing/different backups; it never
silently regenerates a key. The historical key IDs must be retained for old
capsules. Loss of both copies prevents decryption. Keep an independently
secured offline backup: the application validates two files, not backup-media
independence or an organization's disaster recovery procedure.

The mapping itself remains sensitive plaintext, as in legacy YAML. Treat the
whole capsule like the original. The result hash binds a capsule to its own
masked file; wrong, damaged or altered pairs fail without publishing plaintext.
An uploaded pair is owner-scoped for processing, but possession of a correct
pair intentionally allows recovery: this is a portable recovery capability,
not an account-bound DRM scheme. The same server keyring is required after
the source/batch has been deleted. Restoration returns the exact uploaded
bytes, including original XLSM macros; restored macros are never executed.

Legacy YAML remains supported and restores values only; the UI states that
this is not byte-exact recovery. Existing opt-in PDF pixel keys retain their
separate canonical-raster contract; this Office stage does not silently
replace them or change irreversible PDF's default.

## Supported content and refusal matrix

| Format/part | Supported behavior | Refusal or limitation |
| --- | --- | --- |
| DOCX body, tables, headers/footers, visible inventoried XML | Existing detector/rewrite, visible proposals and source ranges | Unprocessed content, custom XML/properties, images/objects, fields and external relations refused |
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

Preview and manual ranges refer to the immutable admitted source. Manual
selection shows the selected fragment and requires an explicit Add-mask
action. Proposal decisions are stored on the server. Export independently
searches XML text/containers, attributes and part names for accepted values;
unresolved remnants block export. ZIP comments, extra fields and source
timestamps are removed. A repeated accepted value outside the chosen location
can therefore cause conservative refusal rather than an incomplete success.

## Batch ZIP

One bounded picker/drop handler admits at most 20 entries, a 20 MiB ZIP,
25 MiB per entry, and 100 MiB of **actual** inflated bytes. Safe paths,
Unicode/case duplicate detection, links, encrypted entries and nested archives
are checked. DOCX's own ZIP container is exempt from the nested-archive ban
and receives its own package checks. CP866 names are decoded for UI only.
OS metadata entries are skipped but still count toward limits.

The PostgreSQL inventory job produces a private manifest. Child IDs are
persisted before row creation to make reconciliation crash-idempotent. Explicit
selection starts individual reviews; one document's failure does not confirm
or fail another. Reload lists server state. Output ZIP contains only current
confirmed DOCX results as `document-001.docx`, etc., never originals, keys,
original member names or archive comments. Download each key separately.

## Acceptance status

Enabled stages are discoverable on the entry screen in “Новые возможности”:
batch ZIP, XLSM import, limited RTF import and exact-original recovery. Actions
reuse the existing file picker or select the batch workspace; they do not enable
flags or auto-confirm documents. The recovery action first switches to the common
multi-file recovery picker. Disabled stages are not advertised. RTF retains its
visible pilot warning, and approved ordinary/secret themes use their existing tokens.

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
