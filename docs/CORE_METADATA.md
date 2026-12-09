# Reversible Office author properties

This local change adds metadata protection to every final DOCX/XLSX masking
export, independently of selected entity types, operator profiles and amount
opt-in. It does not change uploaded sources, PDF handling or detection rules.

## Field contract

`back/src/masking/core_metadata.py` reads the immutable source's
`docProps/core.xml` by namespace-qualified names:

| Source property | Nonempty exported value | Recovery target |
|---|---|---|
| `dc:creator` | `[DOC_AUTHOR]` | original `dc:creator` |
| `cp:lastModifiedBy` | `[DOC_LAST_MODIFIED_BY]` | original `cp:lastModifiedBy` |

An absent property stays absent; an empty property is not populated. Whitespace
is a nonempty value and is protected/restored exactly, including XML-escaped
carriage returns. Duplicate properties, unsafe XML or an oversized core part
are refused. This does not claim that author names copied into document content,
images, other properties or workbook sheet names are automatically protected.

Word review retains its existing removal of comments and revision history and
clearing of all other document-property text. Recovery restores only these two
properties, not discarded history, titles or other cleared metadata. The
ordinary non-review DOCX transformer retains its existing handling of other
properties. XLSX author processing patches only the two XML field fragments;
all other package-entry contents remain as produced by the existing exporter.
The monetary formula/chart recovery mechanism is unchanged.

## Separate recovery keys

Ordinary Russian YAML entity sections and placeholder numbering are unchanged.
The separate YAML additionally carries one versioned comment:
`# core-properties-recovery-v1 <base64 JSON>`.

The record stores the exact two field states, their qualified targets, bounded
inverse XML edits, the previous ZIP comment, format/version, a random nonce,
and hashes of the ordinary keys and masked file. The masked ZIP contains only
an opaque binding marker in its archive comment, never this recovery record.
Base64 is serialization, **not encryption**. Treat the entire YAML as original
confidential data, including metadata-only keys with no entity sections.

The metadata layer wraps the existing XLSX monetary export and is wrapped by
the existing selective-variant binding. Recovery unwinds those layers in reverse
order, restores body/cell values, then restores the two author fields. Missing,
foreign, edited or mismatched keys fail atomically (HTTP 422; durable DOCX job
`invalid_keys`, non-retryable), without a restored file. Keep the downloaded
file untouched: editing or re-saving it invalidates its exact-file binding.
This binding detects mismatches; it is not a digital signature or encryption.
Legacy unbound files remain recoverable by their existing keys.

`ENGINE_COMPAT_VERSION` is incremented so pre-change cached exports cannot
bypass metadata protection. Metadata fields are not detector findings and do
not add artificial person/organization counts or ordinary masking keys.

## Verification

- `back/tests/test_core_metadata.py`: both formats, exact field restoration,
  foreign/tampered keys, empty/absent/one-field/whitespace states, UTF-16,
  duplicate fields, field-local ZIP changes and durable invalid-key handling.
- Existing DOCX/OOXML, XLSX, monetary chart/formula and variant regression suites
  retain their previous content/format assertions; recovery now passes the full
  own YAML, and old ordinary-key golden sections remain unchanged.
- `front/src/shared/api/__tests__/mask.test.ts`: metadata-only YAML validation.
- `front/e2e/core-metadata.smoke.spec.ts`: actual document/YAML downloads and
  restoration for DOCX/XLSX, three built-in profiles plus one custom profile,
  with amounts off/on; foreign-key refusal and unchanged input fixtures.

Run backend checks with the isolated test PostgreSQL/Valkey described in
[TESTING.md](TESTING.md), then:

```sh
uv run --directory back pytest -q --cov=src --cov-branch --cov-fail-under=80
uv run --directory back ruff check
uv run --directory back ruff format --check
uv run --directory back ty check --python-platform linux
bun run --cwd front test --coverage
bun run --cwd front lint:check
bun run --cwd front typecheck
AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15004 E2E_BASE_URL=http://127.0.0.1:15004 bun run --cwd front test:e2e --project=smoke core-metadata.smoke.spec.ts
```

Use a disposable local stack and synthetic fixtures, never private documents or
production credentials. A local passing test is not a published release.
