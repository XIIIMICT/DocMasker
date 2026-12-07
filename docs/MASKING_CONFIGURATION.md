# Keys, configuration and extension recipes

Phase 4 replaced the profile system with **one immutable masking configuration**
plus validated exception/lexicon files. The canonical label catalogue, every
curated vocabulary list and all `always_mask`/`never_mask` exceptions live in
`back/config/masking/`; Python keeps only algorithms, normalization, span
merging and safe matching. Decisions: `docs/adr/0001-masking-profiles.md`
(historical, superseded), `docs/adr/0003-postgres-job-foundation.md`.

## Configuration layout

```text
back/config/masking/
  labels.yaml                 # canonical catalogue; sequence = keys-section order
  lexicons/
    organizations.yaml        # legal-form abbreviations/phrases, lead words
    persons.yaml              # role/greeting exclusions
    addresses.yaml            # abbreviations, keywords
    common.yaml               # literal trim chars
  exceptions.example.yaml     # synthetic values only (committed)
  exceptions.yaml             # private runtime file (gitignored, mounted RO)
```

`back/src/masking/config.py` loads the files once at startup into an immutable
`MaskingConfig` snapshot. Invalid YAML, unknown label/match mode, duplicate
normalized values, `always_mask` ↔ `never_mask` conflicts, a leftover `order`
field or a missing required file fail startup with a clear
`MaskingConfigError`. The snapshot's non-reversible digest is part of the
versioned cache key (§4.3), so any exception change invalidates cached results.

Validate without starting the app:

```sh
uv run --directory back python -m src.masking.validate_config
uv run --directory back python -m src.masking.validate_config --dir ./config/masking
```

Never log exception values — only the fixed config path, schema version, entry
counts and the digest prefix. Do not commit real names/PII into
`exceptions.yaml`; mount it read-only in production. Hot reload is deferred: a
running job uses one immutable snapshot, restart is the update mechanism.

## Labels catalogue

`labels.yaml` is the single source (no `order` field — the sequence defines
output order):

```yaml
schema_version: 1
labels:
  - id: person
    title: Физлица
  - id: phone
    title: Номера телефонов
  - id: email
    title: Email
  - id: link
    title: Ссылки
  - id: organization
    title: Организации
  - id: address
    title: Адреса
  - id: amount
    title: Суммы
  - id: snils
    title: СНИЛС
  - id: passport_ru
    title: Паспорт РФ
  - id: bank_details
    title: Банковские реквизиты
```

It is published as `GET /api/labels` and compiled into
`front/src/shared/api/labels.generated.ts` by
`bun run --cwd front gen:labels` (CI verifies the generated file is fresh).
`KEYS_SECTION_TITLES` / `KEYS_TITLE_LABELS` and the tooltip titles in the
frontend come from that generated file — no independently maintained hardcoded
lists. Backend validation remains authoritative.

## Keys file format

### Current (written by every mask)

```yaml
Профиль: russian-default
Физлица:
  - Иван Петров
```

- `Профиль` (capital `П`) is **legacy metadata** now that there is one runtime
  configuration. Writers still emit it for compatibility; readers accept and
  ignore it (including a foreign value). **No `версия` / `версия_профиля` keys**
  are written or read — that pre-prod envelope was retired (§5.2).
- Section titles come from `labels.yaml`; a file **without** the marker (legacy
  envelope-less shape) also restores.
- **Empty sections are omitted.** `keys` is an empty string when nothing was
  masked.
- Numbers restart at 1 within each section: the n-th value of `Физлица` is
  `[PERSON_n]`.

### Legacy (envelope-less, read-only)

```yaml
Физлица:
  - Иван Петров
Организации:
  - АО «Росхим»
```

### Validation (both sides)

`validate_keys_yaml` (`back/src/masking/mapping.py`) rejects empty/malformed
YAML, unknown sections (including retired version keys), non-list sections,
empty values, duplicate values within a section and a duplicated section name.
The frontend mirrors it in `shared/api/mask.ts::validateKeysYaml` on every
keystroke; the section-title list is generated from `labels.yaml`, so the two
validators cannot drift. Cross-language agreement is covered by tests.

## Exceptions (`exceptions.yaml`)

Typed, literal data — never executable code or regex:

```yaml
schema_version: 1
always_mask:
  organization:
    - value: "Росхим"
      match: case_insensitive
      variants: ["Росхима", "Росхиме", "Росхимом"]
  person: []
  address: []
never_mask:
  organization: []
  person:
    - value: "Иван Иванов"
      match: case_insensitive
  address: []
```

- `match` is `exact` / `case_insensitive` / `token_sequence`. Values are NFC
  normalized, trimmed, whitespace-collapsed; `ё`/`е` are **not** equivalent.
- No substring matching by default (word boundaries); a `never_mask` entry
  suppresses **only** an exact whole detected span, never a larger overlapping
  one. `always_mask` spans pass through the normal overlap policy and key
  numbering.
- A normalized value present in both `always_mask` and `never_mask` fails
  startup. `Росхим` force-mask behavior is preserved from the old hardcode.
- Review proposals expose a boolean `dictionary_match` when a detected span
  contains a same-type `always_mask` value. The UI uses it for a separate
  highlight and count; it is not a confidence score. Configured values remain
  private and are never returned by the API.

## Recipes

### Add a new label

1. `back/src/masking/rule_based.py` — one `_find_<label>` provider.
2. `back/src/masking/detectors.py` — one `Detector` registry entry.
3. `back/config/masking/labels.yaml` — one row (id + Russian title) in the
   desired output position.
4. `front`: `bun run --cwd front gen:labels` (CI checks freshness).
5. Tests: detector case, keys round-trip, `validate_config`, front validator.

Never hard-code a new label into the orchestrator or duplicate the title chain.

### Add an exception / lexicon entry

Edit the appropriate YAML under `config/masking/` (private `exceptions.yaml`
for real values), run `validate_config`, and bump `MASKING_RULESET_VERSION`
when output semantics change. The config digest already changes automatically
with file contents, so cached results are invalidated.

Operators may use **Предложить в словарь** on an organization proposal card in
DOCX or XLSX. Other labels are excluded so personal identifiers cannot be
submitted to the global dictionary. The operator chooses one of the two
distinct rule meanings (`always_mask` or `never_mask`), gives a reason and
required self-reported employee full name/email, and explicitly consents to send
those contact details with the selected organization name, type and reason.
These contacts are not verified employee credentials and are not persisted by
the form. Both notification bodies include the self-reported sender block. The document, filename and surrounding text are
not sent. The request is delivered through the configured
Telegram bot and optionally SMTP; the app does not keep a request queue or
change configuration. The administrator reviews the notification and, if
approved, manually applies the entry to private `exceptions.yaml`, validates
the configuration, and restarts the service. A rejected request leaves the
configuration unchanged. This is a review/notification flow, not user-editable
configuration CRUD; dictionary changes remain administrator-only.

### Cache invalidation release checklist (Phase 3/4)

| Setting | Bump when |
|---|---|
| `CACHE_NAMESPACE_VERSION` | key construction or stored cache-entry structure changes |
| `MASKING_RULESET_VERSION` | detection/masking semantics change the output |
| `MASKING_CONFIG_DIGEST` | `auto` computes it from the loaded snapshot (any config change) |
| `RESULT_MANIFEST_VERSION` | result archive/manifest contract changes |
| `KEYS_FORMAT_VERSION` | keys YAML format changes |
| `DOCX_TRANSFORMER_VERSION` | OOXML transformation changes |
| `CACHE_KEY_SECRET` | intentional full invalidation (rotating the secret) |

TTL alone is not an invalidation strategy. Never log a full cache key or
fingerprint (they are HMAC'd so predictable PII cannot be guessed).

## Deferred (do not implement without an ADR / maintainer decision)

- User-editable configuration CRUD, DB-stored rules (would require auth —
  `TODO.md`), profile selector, hot reload.
- Generated TypeScript types for the whole API from OpenAPI (Phase 6).
- A broad precision/recall corpus instead of focused exception regressions.

### Optional financial amounts

`amount` («Суммы») is a separate catalogue category and is excluded from
ordinary masking and review by default. DOCX review can opt in using the
`include_amounts` field on `/api/review-file`; the UI exposes this as an
explicit checkbox. The DOCX MVP detects explicit currency values (for example,
`150 000 руб.`, `1.250,00 ₽`, and `$2,500`), Russian cardinal amounts ending
in a currency word, and digit-plus-words pairs in parentheses. It can use
amount context from a single current-column heading in a simple unmerged
Word table, such as price, VAT, or total. Column role/currency never inherit
neighbouring headings. Full dotted and ISO date ranges are protected; signed
rubles and kopeks are combined with Decimal before the sign is applied. Percentage rates, common units, and labelled identifiers are
excluded. A single comma or dot followed by three digits is treated as
ambiguous and is shown for review only when money context exists; the detector
does not guess a locale. For paired digits and words, one decision replaces
both numeric portions while preserving currency words and punctuation; a
mismatch is shown as two candidates with a warning. Explicit quantity × price
= total text and simple tables containing quantity, price, and VAT/total show
a formula reconstruction warning. Explicit VAT rates alongside «с НДС», «без
НДС», «НДС сверху» or «в том числе НДС» also show a review warning; the card
identifies amounts labelled as VAT without calculating a replacement. The
detector never claims that hidden amounts cannot be inferred from remaining context. It is not classified as
personal data, and the usual keys YAML label section preserves reversible
export behavior. This first release covers DOCX only; XLSX amount detection is
a separate later stage.

### СНИЛС

`snils` («СНИЛС») is a standard detector category and uses the existing
reversible keys section. It finds eleven ASCII digits, allowing one optional
separator between digits: space, tab, non-breaking space, narrow
non-breaking space, or hyphen. The detector keeps the exact source substring
and offsets, including separators. It masks every format candidate even when
the control number is invalid, so OCR and source-data errors are not left
exposed. Review proposals separately include `checksum_valid`; this only
checks the control number and does not establish that the number was issued.

The control-number algorithm follows the [FNS description](https://www.nalog.gov.ru/RN77/TAXATION/insprem/).

### Паспорт РФ

`passport_ru` («Паспорт РФ») finds a four-digit series and six-digit number.
Digits can be contiguous or separated by a space, tab, non-breaking space,
narrow non-breaking space or hyphen. The separator between series and number
can also contain `№` or `номер`, as in `Паспорт РФ: 00-01 № 000001` and
`серия 00-01, номер: 000001`. The exact substring from the first series digit
through the last number digit becomes one `[PASSPORT_RU_N]` placeholder. The
keys preserve the original punctuation and spaces for restoration.

All format matches are masked, including values without passport wording.
The review's `context_found` flag reports whether `паспорт`, `серия`, `номер`,
or `паспортные данные` appears within 60 characters of the value. When a phone
matches the same span, the phone label takes precedence. Set
`MASKING_RULESET_VERSION=2` when deploying this rule to invalidate cached
results from the previous version.

### Банковские реквизиты

`bank_details` («Банковские реквизиты») groups signature-bound financial
identifiers into one reversible label section. It finds БИК and КПП as nine
digits, ИНН as ten or twelve digits, a 20-digit account after `р/с`, `к/с`,
`расчётный счёт` or `корреспондентский счёт`, and a 13–19 digit card number
after `карта` (including inflected forms). Accounts and card numbers may use
spaces, non-breaking spaces or hyphens between digits. No numbers are
classified by length alone; this reduces collisions with unrelated codes.
Each review proposal reports its subtype as `detail_kind`. No Luhn check or
confidence estimate is made. Apply/export masks accepted spans using the
existing keys YAML mechanism.
