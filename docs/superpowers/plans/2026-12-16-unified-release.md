# Unified Production, Queue Deletion and PDF Rotation Implementation Plan

> **For agentic workers:** Execute inline with executing-plans; preserve existing dirty worktrees and do not spawn implementation workers.

**Goal:** Reconcile the deployed France application into one branch, support complete owner-scoped queue deletion, finish PDF rotation acceptance, and deploy using unprivileged database roles.

**Architecture:** Start from the verified c6ad production sources and preserve native Office/PDF fixes while reconciling shared modules. Add owner-scoped deletion through existing artifact expiration/cancellation contracts. Keep migration ownership separate from API/worker runtime privileges and switch application containers only after isolated acceptance.

**Tech Stack:** FastAPI/Python/uv, Next/React/HeroUI/Bun, PostgreSQL, native Linux amd64 runners.

**Spec:** Current user request; docs/API.md, docs/SECURITY.md, docs/PDF_OCR_MVP.md and docs/OPERATIONS.md.

## Global Constraints

- No document values, filenames, keys, credentials, database messages or tracebacks in operational logs.
- Preserve other worktrees, shared France ingress, neighboring services, document ownership, profile isolation, deadlines, and current review decisions.
- Keep code and agent documentation English; user-facing UI/API strings Russian.
- No commit or push without a further explicit instruction; the new branch holds the consolidated working changes.
- No Docker daemon restart on Mac or France. Use isolated Linux staging with separate PostgreSQL/spool and loopback ingress.
- RTF Stage 4 remains frozen; archived prototypes are not release inputs.

## Review Focus

- Clearing one owner's queue must leave every other owner's source and result accessible.
- Active jobs must be cancelled/fenced without publishing after deletion, including derived rotation jobs.
- A failed/partial clear must remain visible and retryable; pending local uploads must not restart after confirmation.
- Rotating one page must preserve other-page decisions and reopen the latest analysis under the original profile/deadline.
- Runtime role must fail DDL, role administration and migration-table writes while normal document/session/queue cleanup still works.

## Tasks

- [ ] Reconcile c6ad frontend/API/native source versions into this branch; preserve current assets and document the source manifest. Verify source parity before adding changes.
- [ ] Port only the final rotation/reopen delta from the frozen fb8-based rotation patch. Verify final owner/profile/deadline and reversible-export tests on native runners.
- [ ] Add owner-scoped selected/all deletion to OperatorQueue using existing retained-document APIs, with a confirmation dialog and pending-job feedback. Cover mixed Office/PDF/ZIP, active cancellation, partial errors and another owner.
- [ ] Integrate runtime/migrator role SQL and a permission-aware readiness check. Test on a dedicated PostgreSQL before applying to the application database; snapshot original ownership/ACLs and application configuration for rollback.
- [ ] Run backend/frontend quality and native amd64 acceptance for three profiles, then build a reproducible manifest and release package.
- [ ] Back up affected production state, drain admission, switch application containers and credentials with rollback, and complete public HTTPS/OCR/queue/rotation acceptance. Stop only temporary staging.

## Execution Ledger

- Started on feature/unified-production-queue-rotation-20261216, based on fb8bf8c, in the existing isolated worktree.
- Ruling: user explicitly requested implementation and deployment; proceed without another plan-approval checkpoint, while retaining the existing no-commit/no-push restriction.
- Production c6ad, final rotation patch, role-plan source tree and previous acceptance artifacts are preserved outside this worktree.
