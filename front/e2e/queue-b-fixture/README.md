# Synthetic queue B acceptance fixture

Uses the real OperatorQueue and its upload, cancellation and deletion UI.
Fetch is replaced only inside this fixture: no API, disk document or container
is accessed. Review navigation is recorded in the page footer; document review
renderers and actual export bytes require an isolated backend and are not covered.

From the worktree root, with the existing front/node_modules symlink:

```sh
bun front/e2e/queue-b-fixture/serve.ts
```

Open http://127.0.0.1:5017. This does not start Next or touch port 5001.

```sh
E2E_BASE_URL=http://127.0.0.1:5017 bun run --cwd front test:e2e e2e/queue-b-fixture.smoke.spec.ts --project=smoke --reporter=list
```

Data: three equal DOCX names with distinct IDs and basic/enhanced profiles,
Office with unknown running progress, review-ready and confirmed Office, a strict PDF at 62% expiring
in seven minutes, and a strict failed ZIP. Every poll reverses Office API order.
Select the second DOCX, focus its filename, wait for refresh and check office-b
remains selected and focused. Search PDF; check 62%, separate expiry and no ETA.
At 390px open Details; verify Drawer and no horizontal page scroll. Bulk removal
must show confirmation. Cancellation/deletion responses are synthetic pending.

Validation: full frontend unit suite 244 tests; queue model 3 tests/8 assertions;
local browser smoke 2 scenarios. Typecheck and lint pass. Earlier fixture failures
were caused by missing browser process.env and Bun's CSS Modules loader; fixture
bootstrapping and namespaced stylesheet remove those issues. No browser installs.

The existing backend-dependent mixed submission/removal scenarios were adapted
to the table and portal dialog but were not executed here. Backend quality,
compose/actionlint, real Office/PDF/ZIP review and export round trips remain
outside this local synthetic verification. The existing active stack is untouched.

Review follow-up checks: four browser scenarios now cover measured/indeterminate
ProgressBar semantics, an absolute PDF deadline across polling using Playwright
clock.fastForward, expiry hiding row progress, and one onReview callback for
office-a with no mutation request. The fixture PDF deadline is fixed at admission.
This callback check does not exercise backend review or export.

Queue actions acceptance covers the neutral menu at desktop and 390px: clearing
is absent outside the menu, and cancelling confirmation sends no mutation.
