# Kashtanka operator guide

[Русский](USER_GUIDE.ru.md) · [Content maintenance](HELP_CONTENT.md)

The header **Инструкция** button opens the three quick-start cards (Upload,
Review, Save). **Что нового** in its footer opens Release history in the same
modal; **Что умеет Каштанка** contains the current detailed Russian operator
manual. Back, dismissal, Escape and reopening preserve the document, output and
unfinished review. Focus returns to the header opener. Small decorative line
icons supplement labels; phone layouts use readable cards and internal scrolling.

Use the shared **Word / Excel** entry to pick or drop a file. The tab lists
available formats, including `.xlsm` and `.rtf` when enabled. The format-specific
review opens automatically and retains the actual format and
filename. PDF / scans remains a separate entry. Text input and `.txt` still work.
Switching entries/modes preserves independent drafts; unsupported files show an
error without clearing a valid draft.

Recovery has one **Документ и YAML или ZIP-комплект** picker/drop area. Select
the document and its `.yaml`/`.yml` together, or one downloaded ZIP. Dropping
over the text, preview or keys view uses the same validation. Different basenames
are allowed; server binding remains authoritative. Invalid/incomplete replacement
preserves a complete draft. Clear it explicitly before staging a new counterpart.
Pasted text/manual YAML and TXT recovery remain available.

PDF is irreversible by default, without keys. Explicit **PDF с ключами
восстановления** export creates sensitive pixel-patch YAML for the exact downloaded
PDF. The same recovery input accepts that pair or ZIP. It restores prepared raster
pixels only, not original bytes, color, PDF structure, OCR, signatures, vectors,
attachments or metadata. YAML contains hidden images and must stay separate; it
is neither encryption nor source authenticity. Office OCR keys restore corrected
Office text, never the source scan.

Choose supported types before analysis. All selects available categories without
accepting findings; Personal excludes organizations/money and shows its exact
composition. Money is initially off. Type changes reset decisions and analyze
the original again. Use Change profile for another variant of the original, not masked output.

Review exact source locations; manual edits remain unresolved until explicitly
accepted. Equal monetary occurrences are independent. Statistics describe work,
not guaranteed recall. The organization-card dictionary form requires
self-reported employee name/email, rule, reason and consent. Configured channels
notify the administrator; there is no automatic dictionary change or status view.

Download the document, separate YAML or combined ZIP. Give recipients only the
masked document. Prepare email opens a draft and downloads the result; attach
and send manually. Restoration requires the untouched downloaded file and its
own keys. XLSX money uses bounded dependency/chart handling with conservative
refusals, not a universal formula engine. Worksheet names remain unchanged.

Every DOCX/XLSX masking export replaces nonempty Author and Last saved by
properties with `[DOC_AUTHOR]` and `[DOC_LAST_MODIFIED_BY]`, independently of
profile and amounts. Only the separate own YAML restores their exact values
to the corresponding fields; a foreign key is rejected. Empty/absent fields
are not filled. Other Word metadata/comment/revision cleanup remains in force
and is not reversed. Copies of names in content still require ordinary review.

YAML contains original restoration data: never send it with the masked DOCX or
XLSX. Its existing technical chart undo patch may also contain necessary original
open values/labels; that patch never enters the output workbook.

The current manual is authored in `front/src/shared/help/guide.ru.json`; release
notes are separate in `releases.ru.json`. Public records require confirmed build
versions and dates. Unreleased local drafts remain in the repository and are not shown in public history.

On Excel step 2, the active data/money section label gently pulses.
Reduced-motion preferences disable the pulse while preserving the selected
button state.

Use «Инструкция» for help; the Info button and timed mode banner are removed.
Money cards retain operational values and warnings without raw Excel format
codes, IDs or locale diagnostics.

The experimental **PDF · скан** mode (0.3.0) offers the Word type catalogue
(amounts off by default), detects selected types over recognized text and
supports independent review and manual pixel masks. It exports a fresh PDF.
Redaction is **irreversible**: no YAML or recovery. Keep your original if you
need the source version. Failed OCR pages require explicit manual review.
See [the PDF MVP contract and limits](PDF_OCR_MVP.md).

In the PDF section, open **Recognize the scan in Word or Excel** and choose
**Word + YAML** or **Excel + YAML** to correct recognized
text/simple tables and accept the recognized text. You can accept all ready
pages together; failed OCR pages require manual review. Conversion starts
existing format analysis using the already chosen profile, without a second picker. Keys restore the corrected new document, never the
original scan/layout. OCR-generated Excel retains text values, never formulas;
unambiguous integer prices under supported ruble headings become pending
source-bound hints only when amounts are selected. Other missed values require
manual assignment. See [the conversion contract](PDF_TO_DOCX_MVP.md).


## Local, unreleased profile workflow

The full pre-analysis [masking profiles screen](MASKING_PROFILES.md) offers
three built-ins (AI excludes amounts; external recipients exclude organizations
and amounts; public release includes all ten categories)
and browser-local custom templates. Opening settings preserves review; only
explicit rerun resets decisions. This is not a published release announcement.

The OCR conversion footer also offers **«Принять распознанный текст всего документа»**.
This explicitly accepts text on ready pages, including unvisited pages; it does not
claim human inspection or accept masks. Failed OCR/raster pages require manual
review. Conversion starts normal Word/Excel analysis using the profile already
chosen before OCR. Review masks separately to reach the standard final downloads,
separate YAML, ZIP, print and email draft.

Word marked-source review starts without constructing a provisional masked
DOCX/YAML bundle. Acceptance waits for the displayed source and exact markers.
Result and keys are generated on tab selection or when decisions are complete;
this never accepts proposals automatically.
