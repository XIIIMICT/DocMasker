# Security

Canonical security boundary and data map. This describes the local audited
implementation, not a claim of production deployment, certification or complete
anonymization. Test evidence and open items: [local audit](SECURITY_AUDIT_2026-12-09.ru.md).
Operational deployment, TLS, backups and log retention remain operator duties.
The completed local iteration and separately scoped VPS/corporate follow-ups are
recorded in [next steps](SECURITY_NEXT_STEPS.ru.md).

The public operator inventory is available under **Инструкция → Что нового → ИБ**,
from `front/src/shared/help/security.ru.json`. Update its dated evidence and open
limits with verified security changes; see [help maintenance](HELP_CONTENT.md).
It does not replace this technical boundary or establish certification.

## Authentication and document authority

The existing Telegram OIDC/widget approval flow is retained. There is no local
user/password database; do not introduce one solely for this audit. Telegram
numeric IDs and approval states live in `auth_accounts`. Bot/client secrets
stay server-side. The optional `AUTH_ACCESS_MODE=temporary` admits anonymous
visitors without identity verification and is suitable only for synthetic
functional testing, not real confidential documents.

The front signs an eight-hour HS256 cookie (`HttpOnly`, host-only,
`SameSite=Lax`, `Secure` under HTTPS). The JWT `jti` references a revocable
PostgreSQL `auth_sessions` row. Every document API requires both the private
BFF bridge and a current session; the backend checks expiry, revocation,
provider and current account approval before executing the action. Browser
headers never establish an actor. Mutating BFF requests require the exact
configured Origin. Signing secrets and bridge secrets are different secrets.

Jobs persist a server-derived opaque `owner_id`; interactive DOCX/XLSX sources
use owner-specific private directories. Status, cancellation, PDF page images,
OCR correction, export and ZIP/YAML result downloads all check ownership.
Foreign and missing objects return the same 404. Admin role is assigned from
server configuration and does **not** grant access to other operators' files.
Trusted internal worker/library calls have no HTTP principal; never expose
that context as an unauthenticated route. Executor context propagation is part
of the security boundary. Existing business unit tests isolate handlers;
`real_security` tests exercise the actual boundary against disposable PostgreSQL.

Logout revokes the server row before clearing the cookie. Removing account
approval also takes effect on the next request. No second login is needed for
an active session to save YAML. A session check protects UI result actions as
well as server downloads; bytes already delivered to a browser or saved to disk
cannot be recalled. Do not treat frontend disabled buttons as authorization.
The global session creation throttle bounds issuance; per-user/network quotas,
a permanent account-revocation UI and edge login throttles are not implemented.

All `/api/*` backend and BFF file responses use `Cache-Control: no-store`.
Artifacts must not be published by a static route, CDN or public bucket.
The browser only calls its own origin; PostgreSQL/Valkey and the backend remain
private/loopback per Compose. Production ingress rules were not inspected by
this local audit. Suppress query strings on auth callback access logs.

## Data map and retention

| Stage / surface | What exists | Access / removal |
|---|---|---|
| Browser upload / review | Original, preview, OCR, decisions; generated results and YAML may be in memory | Current tab; no document persistence in profile storage. Browser downloads are outside app TTL. |
| Upload spool | Bounded `.upload-*`, mode 0600 | Private jobs root, mode 0700. Cleanup on success/error/cancellation; leased orphan GC after TTL. |
| Review sources | Original DOCX/XLSX under `review-sessions/<owner>/` | Owner only; inactivity TTL refreshed by explicit source use, checked on access and swept by worker. |
| Durable jobs | Input, optional decisions/keys, result ZIP | Private UUID-keyed files. DB rows hold IDs/status/owner, not document text. Terminal TTL; queued cancellation deletes artifacts immediately, running cancellation after acknowledgement. |
| OCR/export workspace | Raster pages, OCR words, correction text, request and result | Private leased temporary directory. Normal finally cleanup; abandoned directories swept after at least the maximum native-job time and TTL. Child TMPDIR is inside this workspace. |
| PostgreSQL | Job state/owner, account IDs, session expiry/revocation | Service role; no document bodies/YAML. Expired session rows purged on session issuance after a one-day grace. |
| Valkey / disk result cache | Legacy trusted-internal result references and private payloads, potentially YAML | Authenticated HTTP jobs bypass persistent result caching. Legacy payload TTL GC; missing/corrupt payload = miss. No public cache endpoint. |
| Review metadata cache | Sensitive proposal text, at most 8 entries / 8 MiB | Owner-scoped process RAM; 5-minute TTL checked on access, eviction or process exit. Not an immediate deletion guarantee. |
| Audit / error logs | Time, method, route template, opaque actor/session/object IDs, outcome; fixed codes/error types | No body, OCR, filenames, original values, YAML, tokens or exception messages. Log rotation/retention and proxy/container logs require deployment validation. |
| Admin rule proposal | Consented selected organization, reason and self-reported sender fields | Explicit Telegram/SMTP notification exception, not external document processing. Those services may retain the message. No document/context attachment. |
| Backups | Deployment-dependent copies of DB/spool/config | Not inspected or changed locally. TTL does not erase snapshots, browser downloads or third-party notification messages. |

Closing a tab is not immediate deletion. Approved login notice:
«Файл временно хранится на сервере для обработки и проверки. Временные копии
удаляются автоматически по сроку хранения. Закрытие вкладки не гарантирует
немедленного удаления. Содержимое документов не отправляется внешним сервисам
для обработки».

## Files, native helpers and export

Upload limits count real streamed bytes. DOCX/XLSX ZIP inventories bound entry
count, inflated size and compression ratio; XML uses safe parsing; restoration
YAML is parsed as data through the existing bounded validator, not a Python
object constructor. PDF limits cover pages, raster pixels, elapsed time, memory
and shared native-job concurrency. No macros, document link execution, external
OCR service or LLM document processing is introduced.

DOCX HTML/aFChunk parts are rejected before processing; the preview also disables
altChunks and sanitizes generated HTML with pinned DOMPurify before attachment.
Preview resources cannot use remote image URLs. Word source text/offsets are not
normalized by the sanitizer. Unsupported document objects must not be claimed
as scanned. Monetary export retains its existing fail-closed unsupported-object
checks; see [DOCX support](DOCX_SUPPORT.md), [XLSX export](XLSX_MONEY_EXPORT.md)
and [PDF MVP](PDF_OCR_MVP.md).

OCR/PDFium/Hunspell children receive an allowlisted environment and do not load
the app `.env`; credentials, DB URLs and auth tokens are omitted. This is **not**
an OS filesystem/network sandbox. Python Office parsers run in bounded application
threads; native code still has the service user's filesystem/network rights.
Complete parser sandboxing, egress denial, container resource/pid limits and
least-privilege DB roles remain release risks to validate before hostile files.

Only accepted selected ranges become masks. DOCX/XLSX restoration originals
remain in separate YAML, never in the masked document. XLSX chart recovery deltas
may contain open labels/values required to restore the original chart; they stay
in the existing YAML patch, never in XLSX. Worksheets names remain outside the
masking scope. A raster PDF is rebuilt from masked pixels; irreversible output
without YAML remains the default. Explicit reversible output stores only accepted
cropped pixels in separate sensitive YAML, never in the PDF. Untrusted restore
parsers run in the existing bounded native job child with exact-counterpart
binding, owner checks, fenced whole-result publication and TTL/GC; see
[PDF recovery](PDF_RECOVERY.md). SHA binding is not encryption or authentication.
Original objects, OCR layer and source attachments are never copied. Existing export
and restoration regressions remain mandatory; no universal OCR/Excel-engine or
full-deidentification guarantee is made.

## Secrets and build boundary

Real credentials belong only in the ignored root `.env` or a managed secret
store. Private `back/config/masking/exceptions.yaml` is ignored and mounted
read-only. Backend and frontend Docker contexts exclude `.env*`, local browser
artifacts and private masking exceptions. Never log Settings validation input;
configuration errors log an error type, not a submitted rule or credential.
Unused global npm/npx and pip/ensurepip are omitted from runtime images;
the application venv and required pkg_resources remain intact.
All test credentials/data are synthetic. A local Git-history secret finding
must be triaged without printing its value; do not rotate production credentials
or rewrite history under a local audit authorization.

The backend and frontend Dockerfiles install dependencies with normal TLS
certificate verification and frozen lockfiles. For an approved corporate
proxy, configure registry trust with its approved CA in the build environment
and validate both a successful trusted fetch and a rejected untrusted one.
Use uv's CA bundle settings or Bun's registry CA configuration as appropriate
to the build worker. Keep private trust configuration outside Git.
The current setuptools pin also has two dependency advisories; upgrading beyond
80 breaks the Natasha/pymorphy2 runtime (`pkg_resources`). See the audit for
reachability limits and the required dependency migration, not a blind bump.

## Migration / legal review

Migration `0007_document_ownership` must precede the new app. Old cookies without
a server session require re-entry. Legacy unowned jobs/sources are deliberately
not assigned to the next visitor and are inaccessible through authenticated
HTTP; remove them under normal TTL / an explicitly approved maintenance plan.
Do not guess an owner or copy legacy files into a visitor namespace. Keep the
bridge stable; changing it changes owner pseudonyms and requires a separate
migration/rotation plan. Never roll back this migration while the new app runs.

GOST R 56939-2024 is a secure-development reference, and OWASP ASVS a technical
checklist. Code tests do not establish compliance, attestation, a personal-data
protection level or applicability of encryption requirements. Ask the responsible
security/privacy operator to determine: categories and subjects of data,
152-FZ/Article 19 applicability, localization (including the France deployment),
threat model, PP 1119 protection level, applicable FSTEC Order 21 measures,
identity and administrator rules, retention/deletion/backups, incident handling,
audit-log access, and whether certified cryptographic tools are required.
No legal conclusion is inferred from this source audit.

### Runtime database role

API and workers use `docmasker_runtime`, without ownership, role memberships,
SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS. Its explicit grants are
in `infra/postgres-runtime-grants.sql`; it cannot create schema objects, truncate
jobs or read/write Alembic state. Readiness reads the jobs table with `LIMIT 0`
so missing runtime permissions fail readiness. `docmasker_migrator` owns the six
known application tables; provisioning credentials is an operator-only step.
Apply `infra/postgres-app-roles.sql` only to the dedicated application database
with the `app_database` psql variable, then run migrations and the explicit grant
script as migrator. Reapply reviewed grants after each migration. Snapshot old
ownership/ACLs and application configuration before changing production. Keep
administrator/migrator credentials out of application container environments.
