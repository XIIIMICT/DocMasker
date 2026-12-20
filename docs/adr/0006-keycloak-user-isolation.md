# ADR-0006: Mandatory Keycloak login and user-owned jobs

- Status: **accepted** (maintainer decision 2026-12-17; implementation in
  progress)
- Supersedes: ADR-0002's decision to leave authentication out of scope and
  replace anonymous sessions with required Keycloak login. This ADR also
  defines `owner_sub` as the permitted pseudonymous identity field on job rows.
- Related: `docs/KEYCLOAK.md`, `docs/API.md`, `docs/SECURITY.md`,
  `docs/OPERATIONS.md`, `back/AGENTS.md`, `back/src/jobs/AGENTS.md`,
  `front/AGENTS.md`, `infra/AGENTS.md`

## Context

The maintainer requires authenticated use and separation of durable data by
user. The earlier decision to keep the private deployment anonymous is
overridden. ReportCollector is the implementation reference for OIDC and the
local Keycloak stand, but DocMasker keeps its own ports, UI, backend proxy,
monitoring and deployment layout.

## Decision

- Login is mandatory and uses Keycloak Authorization Code + PKCE S256. There is
  no anonymous, local-password or debug-bootstrap mode.
- The Next server verifies the ID token and UserInfo, then issues an HttpOnly
  `dm_session` HMAC-SHA256 cookie. Session lifetime is configured independently
  of the ID-token lifetime and Keycloak SSO. `AUTH_APP_ORIGIN` is the canonical
  source for redirect URI, Secure-cookie selection and backend CORS.
- The same-origin Next proxy signs `X-DocMasker-*` identity headers. FastAPI
  verifies their HMAC and freshness for every data route and checks Origin on
  writes. Missing or invalid identity is 401; a disallowed Origin is 403.
- The `users` table is keyed by lowercase email and has a unique OIDC `sub`.
  Logins upsert by `sub`. New jobs store that stable subject as `owner_sub`;
  status, result and cancel queries are owner-scoped. Another user's or a
  legacy ownerless UUID returns the same 404 as a missing UUID. Legacy jobs
  remain unassigned and are drained or allowed to expire; no first-user
  backfill is permitted.
- Active-job deduplication and result-cache fingerprints are scoped to the
  owner. No cross-user result sharing is permitted. The worker remains a
  trusted service actor for execution and maintenance.
- `user` is the default role and has all current masker capabilities. `admin`
  is reserved in the schema but has no UI or privileges until a separate
  decision enables it.
- Auth routes have per-process rate limits using the configured trusted proxy
  count. General API rate limiting and public deployment hardening remain
  separate operator gates. DocMasker remains a private, single-tenant service.

## Consequences

- Keycloak and the shared HMAC secret are required runtime configuration.
- Existing ownerless jobs cannot be fetched through the user API; drain them
  before migration or let their established retention expire them.
- User email may change without transferring job ownership because ownership
  uses the stable OIDC subject.
- This decision does not provide organization tenants, admin privileges,
  quotas, token revocation or public-facing deployment readiness.
- Migration history stays linear from `0002_staging_recovery`. Users and owner
  columns are added in `0003_users_identity` and `0004_job_ownership`; the
  `0005_document_workflows` adds owner-scoped review/batch metadata and
  processing lanes. `3248fa2b6afd` adds the account theme preference.

## Verification

Unit and PostgreSQL integration tests cover signed identity validation,
owner-scoped reads/cancellation, owner-isolated dedupe/cache keys, migration
shape and no PII in logs. The CI browser suite uses the real local Keycloak
realm and compares foreign and missing job ids for two independent users.
Verification with the target issuer and database remains a release gate in
`docs/PRODUCTION_READINESS.md`.
