# pdf_ocr/ — isolated PDF masking and pixel recovery

Durable contracts and limits are in `docs/PDF_OCR_MVP.md`, `docs/API.md` and
`docs/SECURITY.md`. Conversion editing belongs to `back/src/pdf_to_docx/`.

- Every operation and artifact is owner-scoped. The API and worker orchestrate
  jobs; only the networkless, credential-free native handler parses PDF and
  renders/recognizes pages. Keep the Landlock ABI 6 and seccomp fail-closed
  boundary, socket peer check, resource limits and runtime fingerprint probe.
- Bind review decisions, page rasters, exports and recovery to the exact source
  and runtime. Rejected, unresolved, stale or overlapping decisions must not
  silently produce a result. A page edit revokes its explicit review check.
- Default masking publishes raster-only PDF. Pixel recovery is opt-in and
  validates the paired output, geometry and pixels; it does not restore the
  original PDF bytes or hidden structures.
- Draft contents are private spool files; SQL contains only owner, revision and
  digest. Export checks the exact saved revision. Attempt artifacts are fenced
  and generic job download must never expose an internal workflow archive.
- Failed PDF inputs can be retained for explicit retry only until job expiry or
  owner deletion; cancelled jobs and abandoned staging are cleaned up. Never
  log document values, OCR, keys, filenames or native exception messages.
