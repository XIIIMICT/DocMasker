# ADR 0007: Format-aware review-selection presets

- Status: Accepted
- Date: 2026-12-17
- Supersedes: ADR-0005's decision to remove category selection and its selector.
  The immutable detector-configuration decision remains in force.

## Context

The immutable startup configuration keeps the detector catalogue, curated
lexicons and exceptions consistent across requests. Users also need to choose
which supported categories a document review should inspect. Those are separate
concerns: a review choice must not rewrite deployment rules, and a later export
protection tier must not silently change which categories were analyzed.

## Decision

- Keep `labels.yaml`, lexicons and exceptions in one immutable, validated
  startup snapshot.
- Declare format-specific supported and default category IDs in
  `review_types.yaml`. Validate every selection against that policy and the
  canonical label catalogue.
- Provide three built-in presets: `ai` excludes amounts, `external` excludes
  organizations and amounts, and `public` includes every supported category.
  Users may adjust the category selection and save preferences in the
  browser-scoped UI store; those preferences contain no document values.
- Keep money detection opt-in. The default pipeline skips amounts. A validated
  selection that includes `amount` enables the detector for that analysis
  in text, TXT and DOCX, including durable jobs.
- Return a versioned selection snapshot tied to format, registry, preset and
  engine versions. Review analysis identity also binds the source hash,
  selected categories, policy, immutable rules/configuration and snapshot
  context. A changed input produces a new analysis identity.
- Keep category selection independent from document export protection and from
  the legacy `Профиль: russian-default` keys-file metadata marker.

## Consequences

The profile catalogue and snapshot endpoints expose configuration metadata
only. Review execution, decisions and result publication consume the validated
selection in the document workflow. Any cache or deduplication key for that
workflow must include the selected category set, source, ruleset and profile
snapshot. The detector catalogue remains the single source for Russian keys
section titles and generated frontend label IDs.

## Verification

Selection policy, preset exclusions, format support, stale snapshots and
analysis identity are covered by `back/tests/test_profile_policy.py`. The
frontend store, scope isolation and snapshot model are covered by tests under
`front/src/features/masking-profiles/`. `front/e2e/smoke-profiles.spec.ts` exercises
preset changes, manual selection, saved templates and job recovery.
