# office/ — server-side document workflow guide

This area owns owner-scoped review and batch metadata. Durable format contracts
belong in `docs/DOCX_SUPPORT.md`, `docs/ARCHITECTURE.md`, `docs/API.md` and
`docs/SECURITY.md`; do not duplicate them here.

- `owner_sub` is the stable OIDC subject for every review and batch. Every read,
  edit, confirmation, download and cleanup query must scope by owner and return
  the same not-found response for another user's id.
- PostgreSQL stores hashes, revision/version metadata, safe state, policy and
  private artifact references. It must not store document text, entity values,
  keys, passwords, filenames or raw exception text. Review analysis stays in a
  private artifact with a content hash.
- Expiry is separate from deletion: cleanup is bounded by owner and deadline,
  preserves concurrent new work, and deletes artifacts only after the row is
  no longer publishable.
- Keep confirmation fenced by revision, decision hash and operation token.
  Stale edits must fail before producing a downloadable artifact.
- `repository.py` is the database authority and shares the jobs repository's
  connection pool. Reserve operations under a row lock; attach only jobs owned
  by the same `owner_sub`; publish review/confirmation metadata only after the
  current owner's job succeeds. Editing increments `revision` and clears the
  result reference before reporting success.
- `storage.py` uses opaque UUID directories and a fixed artifact-name allowlist
  under the private jobs volume. Keep original bytes and analysis out of SQL;
  do not introduce host paths, filenames, or arbitrary artifact names into the
  repository API.
- `router.py`, `service.py` and `jobs.py` connect the private ledger to the
  worker. A review becomes ready only after its analysis and source binding
  are checked. An unattached reservation times out without invalidating a job
  that was attached concurrently. Worker maintenance revokes expired reviews,
  cancels active jobs and removes their private artifacts before purging rows.
- A derived write must not recreate a deleted review directory. Keep cleanup
  retryable when a worker still owns a job or an artifact cannot be removed.
- A sanitized display name may be stored in the private `name.txt` artifact
  and returned only to the authenticated owner. It must not enter SQL or logs.
  New reviews do not implicitly delete previous sessions.
- The isolated handler validates ZIP paths, member types and actual expanded
  size before submission. Accepted entries use owner-scoped reviews and the
  selected categories. Pair packages and all-or-nothing batch recovery are
  assembled in the browser; never log or send their passwords to the server.
- Review, confirmation, ZIP inventory, RTF conversion and original recovery
  run in the selected credential-free isolated Office handler; readiness must
  probe its actual fingerprint. A strict handler is single-use, and enhanced
  jobs use the dedicated lane. No weaker-profile fallback is allowed.
- A PDF-to-XLSX handoff is accepted only with the exact source digest; money
  selections are recomputed against the workbook and require user decisions.
