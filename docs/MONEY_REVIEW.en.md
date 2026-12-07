# Money detection and human review

[Русский](MONEY_REVIEW.ru.md)

This records the accepted implementation scope so a developer does not need
conversation history. Detailed algorithms and contracts retain their canonical
documents; this overview does not replace them.

## Word MVP: detection, human review and reversible masking

**Requested:** find numeric/spelled amounts, VAT amounts and monetary Word
columns; show the exact replacement span; require explicit acceptance; warn
about possible remaining copies.

**Implemented:** deterministic money parsing, roles and warnings; original
paragraph/node locators; shared code-point/UTF-16 conversion for highlights and
selections; independent money decisions; boundary edits remain pending;
server validation of exact text, complete subranges and overlaps; clean DOCX
export with separate reversible YAML keys. Acceptance is disabled while preview
preparation is busy. Shifted Word rows and whole-grapheme boundaries, including
flags and emoji modifiers across runs, have regression guards.

**Acceptance:** the selected repeated occurrence is highlighted and replaced at
its exact location, while another may remain unchanged. Invalid/overlapping
server requests fail. DOCX → mask + keys → restoration and real browser download
are tested.

**Limits:** ambiguous/shifted money headings are not guessed; images have no
OCR; DOCX part coverage and removed metadata/revisions are documented separately.
No warning is not evidence of complete anonymization.

- Specification/coverage: [DOCX money review](DOCX_MONEY_REVIEW.md).
- Contract: [API](API.md), [DOCX support](DOCX_SUPPORT.md).
- Regressions: `back/tests/test_money_review_regressions.py`,
  `front/e2e/docx-money.smoke.spec.ts`, frontend coordinate/viewer tests.

Change order: Word MVP and its shared textual money parser first; additional
formats use separate commits and specifications.
