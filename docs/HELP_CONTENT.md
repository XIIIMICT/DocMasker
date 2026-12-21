# Operator help and authored release history

The existing header **Инструкция** trigger and its three quick-start cards stay
in `front/src/shared/ui/welcome-guide.tsx`. **Что нового** switches the same
modal to the **История релизов** tab; **Что умеет Каштанка** is the current
operator manual, not a changelog. **ИБ** opens a separate security page in the same modal.
**Назад к инструкции** returns to the cards.
Closing or navigating help changes only local help state, never document,
review decisions, previews or source sessions. Keyboard focus moves to the
selected help tab, returns to the quick-start button on Back, and returns to
the header opener after dismissal, including Escape and initial auto-open.

## Canonical content files

- `front/src/shared/help/guide.ru.json`: formats, ten currently configured types,
  synthetic source → reason → operator examples, false-positive counterexamples,
  steps, dictionary proposals, downloads/email, dependency limits and recovery.
- `front/src/shared/help/security.ru.json`: dated public security inventory, complete
  implemented measures, verification scope and unresolved deployment limits.
  `shared/ui/security-guide.tsx` renders text/lists with safe inline emphasis,
  never raw HTML or remote resources.
- `front/src/shared/help/releases.ru.json`: one authored structured history with
  a separate optional draft. No database, admin interface or publication service.
- `front/src/shared/help/release-history.ts`: data types, validation and public
  ordering. `shared/ui/help-center.tsx` renders data without per-release changes.
- `docs/HELP_CONTENT_AUDIT.md`: source/test evidence for user-visible assertions.

All icons are decorative small Iconoir line icons matching the quick start;
labels remain readable. Components/surfaces are standard HeroUI v3 with semantic
theme colors. Formats/types use fixed-width wrapping tables in wide modal containers and
complete cards in narrower containers, including phones and tablets.
Long content scrolls inside the modal, with navigation/dismissal in the footer.

## Release record format

```json
{
  "version": "<confirmed semantic version>",
  "title": "<short operator-facing release title>",
  "releasedAt": "<actual YYYY-MM-DD release date>",
  "audience": "operators",
  "added": ["Visible operator-facing addition"],
  "improved": [],
  "fixed": [],
  "important": ["Changed behavior or limitation, if applicable"]
}
```

This is a schema example, not a real release. Versions are unique; dates must
be real ISO dates and records newest-first. Do not copy a package placeholder,
commit date or planned date as evidence of deployment. Until the released build
has a confirmed version/date, keep notes in `draft`, which deliberately has no
version/date. Drafts are repository-only and never rendered in public history.
Do not generate notes from commits.

A release with no user-visible changes uses `audience: "internal"` and a
nonempty `internalReason`; its empty change arrays do not create an empty
operator card. The unit suite rejects duplicates, invalid dates, reversed
order, empty public records and unexplained internal-only exceptions.

## Maintenance and acceptance

The release checklist in `docs/WORKFLOW.md` requires authored release notes for
every visible change, and guide updates when steps, formats or limitations
change. Audit actual UI/config/handlers first; never document a candidate as
verified identity, a mail draft as a sent attachment, or unsupported formula
processing as a universal Excel engine.

```sh
bun run --cwd front test src/shared/help/__tests__
bun run --cwd front lint:check
bun run --cwd front typecheck
E2E_BASE_URL=http://127.0.0.1:15002 AUTH_ACCESS_MODE=temporary AUTH_APP_ORIGIN=http://127.0.0.1:15002 bun run --cwd front test:e2e --project=smoke e2e/help-center.smoke.spec.ts e2e/welcome.smoke.spec.ts
```

`help-release-fixture.smoke.spec.ts` additionally inserts synthetic release
records into the data file and checks the newest visible card in a real browser,
without editing the component. Run with `E2E_HELP_CONTENT_FIXTURE=1` **only on an
isolated local watched frontend**, not against production or a shared build.
The test restores the exact original bytes in `finally` and verifies restoration.
Synthetic fixture versions must never remain in the history submitted for release.

## Security inventory maintenance

The owner-approved employee brief is published verbatim as structured text in
`security.ru.json`; the initial snapshot is dated 2026-12-11. It is the single
operator-facing content source. Technical boundaries remain in `docs/SECURITY.md`.
Update this page when security requirements are implemented or the deployment
changes: record the verification date, distinguish code/tests from observed live
settings, retain open risks and evidence limits. Never promote planned controls
to implemented controls or assert certification. Do not copy secrets, document
values or private infrastructure configuration into this public page. A normal
frontend release publishes updates; no separate server database is needed.

`e2e/security-help.smoke.spec.ts` covers all three appearances at 1440/390 px,
keyboard navigation, modal scrolling/closing and draft preservation. The unit
suite checks that every authored paragraph/list item and key limitations render.


### Security page artwork

The owner-supplied Roschim security logo is served locally from
`front/public/roschim-security.png`, byte-for-byte unchanged (SHA-256
`2b5b99daa02bed63f7cfa7ea2ed44a36ec914cd6c83f4ad19e508fb93297f418`).
The security guide CSS module gives it a light backing in ordinary appearances.
Secret appearance uses the separately supplied `roschim-security-secret.png`
on a dark backing (SHA-256
`851ec8f5839595875f08a2893d3c3a7c8ea377e6d35201d73c438e6a4a7891d6`).
The root `data-secret` selects the two exact local images before paint, without
workflow state. Surrounding surfaces use the active palette. Preserve original colors/proportions;
no filters, recoloring or game-icon substitution. Only this help page uses it.
The header, numbered reading cards and distinct caution/open-item treatment
change presentation; the authored inventory and its evidence limits stay intact.

The ИБ tab has two subpages in the same dialog. The corporate deployment brief
is authored in `corporate-connection.ru.json`; its Markdown download is rendered
from the same content. Examples use generic service names and contain no access
credentials or private deployment details. The brief describes future infrastructure
and identity integration.

Maintain security work in `security-backlog.ru.json`. Give each entry a stable ID,
a scope, a status, the requirement it addresses and a testable acceptance
condition. Append dated change records that explain the work and what it
verified or closed, including the environment and the remaining scope where
applicable. Record local acceptance separately from rollout. Keep the history
when updating the current status and put the newest records first.
Use a dated `verifiedAt` list item in `security.ru.json`
when a newly verified control merits emphasis. Remove stale emphasis during
the next content review. The date records verification of that control, not the
date when the help page was built.

## Version 0.6.5

The 2026-12-21 operator entry records the deployed VM100 parallel Office work,
immutable original reuse, one-shot strict preparation and publication fixes.
It explicitly limits concurrent native jobs to two and PDF to one.
The frontend package version matches this entry. Backend acceptance evidence
remains in PARALLEL_FOLLOWUP.ru.md and BASIC_PARALLEL_VM100.ru.md.

On 2026-12-21, the matching frontend was built on VM100 as
kashtanka-front:0.6.5. Authenticated HTML and its served JavaScript contain the
0.6.5 operator record. Temporary login and proxied health returned 200.
The previous frontend image and Compose snapshot remain in
/opt/kashtanka-staging/releases/frontend-065 for rollback.

## Processing location in operator copy

On 2026-12-21, login and security help describe processing and database storage
on VM100 in Russia. Older French-pilot references were made location-neutral
without reattributing historical tests to VM100. Localization cites 152-FZ
Article 18(5). Keep legal claims limited to the territorial database condition.
The public reverse-tunnel ingress still traverses an overseas gateway, verified
via the active host service, so complete 152-FZ compliance is not asserted.
Reference https://www.consultant.ru/document/cons_doc_LAW_61801/cbf4e15b7c330f9372e876cdf2bc928bad7950ef/

The matching VM100 frontend image is kashtanka-front:0.6.5-rf. Verified the
rendered login location, authenticated served security text and removal of old
French-location copy. Login and proxied health returned 200. Eighteen help/auth
tests, typecheck, lint and the x86 frontend build passed. Previous image and
Compose snapshot remain under releases/frontend-065-rf for rollback.
