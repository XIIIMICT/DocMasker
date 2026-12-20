# OCR review, drafts and dictionary

An editable OCR review belongs to one authenticated user and one analyzed
source. Paragraphs and cells can show their originating raster area; a manually
selected rectangle can be recognized again. Suggestions from the bundled
Russian Hunspell dictionary are optional and replace text only after a user's
explicit choice. The files and attribution in `back/config/ocr/` are checked
against the pinned SHA-256 values in `pdf_to_docx/dictionary.py`; no network
dictionary or text-sharing service is used.

Edits, decisions and page confirmations are stored as a private draft tied to
the analysis and raster hashes. SQL stores only owner, revision and digest;
the draft contents remain in the private job spool. Saves use optimistic
revisions: a change from another tab produces a conflict instead of silently
overwriting it. Export uses the currently saved revision and requires explicit
confirmation of every page after its last change. Drafts expire and are
deleted with the owning job and its derived work.
