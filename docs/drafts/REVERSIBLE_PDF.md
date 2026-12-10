# Historical proposal — opt-in PDF pixel recovery

Implemented and verified for release 0.6.0. This preserves the initial proposal;
the authoritative behavior is now [PDF recovery](../PDF_RECOVERY.md) and
[the release notes](../releases/0.6.0.ru.md).

- Explicit «PDF с ключами восстановления» before export, separate PDF/YAML
  downloads and ZIP, retaining irreversible PDF without keys as the default.
- Counterpart-bound canonical RGB restoration in the existing durable
  queue/native resource boundary, with independent PDF schema and owner checks.
- One-PDF entry through picker or whole-card drop, including nested content,
  with ambiguous/unavailable/busy/unsupported/oversized lists refused.
- YAML contains hidden images and must remain separate. Restores canonical
  prepared pixels only, not original PDF bytes, color, OCR, vectors, metadata,
  attachments or signatures. SHA is pair matching, not encryption/authentication.

Common Office/PDF parent integration and secret presentation acceptance must
be reported from actual combined browser checks before publication.
Canonical technical contract: [PDF recovery](../PDF_RECOVERY.md).
