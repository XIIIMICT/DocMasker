# Keycloak authentication

DocMasker requires an OIDC login. There is no anonymous or local-password
mode. Keycloak handles authentication; DocMasker keeps a signed application
session and a local user record. The local stand and external Keycloak use the
same Authorization Code + PKCE S256 flow.

## Login flow

1. `/api/auth/login` creates single-use `state`, `nonce` and PKCE verifier
   cookies (10 minutes), then redirects to the public issuer with the
   `openid profile email` scope. The callback URI is always
   `${AUTH_APP_ORIGIN}/api/auth/callback`. The working page preserves query
   parameters, including repeated values, in the local return path. The
   callback rechecks the normalized path before redirecting.
2. `/api/auth/callback` checks `state`, exchanges the code at the internal
   issuer using `client_secret_basic` by default, verifies the ID token against
   the issuer JWKS and configured signing algorithms, then checks `nonce` and
   confirms `sub` against UserInfo. Token requests and responses are never
   logged or cached.
3. The front upserts the user's profile through the signed internal
   `/api/auth/session` endpoint, then sets the `dm_session` cookie. The cookie
   is HttpOnly, SameSite=Lax and Secure when `AUTH_APP_ORIGIN` is HTTPS. Its
   HMAC-SHA256 signature uses `AUTH_SECRET` and canonical unpadded base64url.
   The verifier rejects padding and alternate representations of the same MAC.
   The configured session lifetime is
   independent of the short ID-token lifetime and Keycloak SSO session. Logging
   out clears the DocMasker cookie; it does not end the Keycloak SSO session.
4. The Next server proxy rejects writes unless the browser supplied the exact
   `AUTH_APP_ORIGIN`, then signs the user identity headers for FastAPI. The
   backend rejects missing, stale or invalid signatures with 401 and rejects
   writes with an unexpected Origin with 403. Job reads, downloads and
   cancellation are scoped to the stable OIDC `sub`; another user's or an old
   ownerless job returns the same 404 as a missing job.

The `users` table uses lowercase email as its primary key and has a unique
`oidc_sub`. Successful logins upsert by `oidc_sub`, refreshing the email,
username, name and verification flag while preserving the stored theme
preference. Profile theme changes are stored in `users.theme` and copied into
the signed session for rendering. Saving a theme never extends the session
deadline or writes the login claims again. The profile dialog offers
`system`, `light`, `dark` and confirmed logout. The header opens this dialog.
Jobs are owned by `oidc_sub`, so an email change does not transfer or orphan a
user's queue. The `user` role is assigned by default. The `admin` value is
reserved in the schema and has no active UI or privileges.

## Configuration

All values belong in the ignored root `.env`. `.env.example` contains the
variable names and local defaults. Generate independent random values for
`AUTH_SECRET` and `AUTH_KEYCLOAK_CLIENT_SECRET`; both must be at least 32 bytes.
Do not use the test values below outside the isolated CI stack.

| Variable | Purpose |
|---|---|
| `AUTH_APP_ORIGIN` | One canonical public HTTP(S) origin with no path or trailing slash. It controls the callback URI, cookie security and backend CORS. |
| `AUTH_KEYCLOAK_PUBLIC_ISSUER` | Issuer URL that the browser can open. |
| `AUTH_KEYCLOAK_INTERNAL_ISSUER` | Issuer URL the Next server can reach for token exchange, JWKS and UserInfo. In a container this is usually the Compose service address. |
| `AUTH_KEYCLOAK_TOKEN_ISSUER` | Exact `iss` value expected in the ID token. Defaults to the public issuer when omitted in code. |
| `AUTH_KEYCLOAK_CLIENT_ID` | Confidential OIDC client id; defaults to `DocMasker`. |
| `AUTH_KEYCLOAK_CLIENT_SECRET` | Client secret shared by the front and local Keycloak import. Keep it only in `.env`. |
| `AUTH_KEYCLOAK_SIGNING_ALGORITHMS` | Allowed ID-token signing algorithms; default `RS256`. |
| `AUTH_KEYCLOAK_TOKEN_ENDPOINT_AUTH_METHOD` | `client_secret_basic` by default; `client_secret_post` is available for providers that require it. |
| `AUTH_SESSION_MAX_AGE_SECONDS` | Application cookie lifetime; default 30 days. It does not extend or validate the Keycloak token. |
| `AUTH_IDENTITY_TTL_SECONDS` | Maximum age of a signed front-to-back identity header set; default 60 seconds. |
| `AUTH_RATE_LIMIT_MAX` | Maximum requests per route in each front process, default 20 per minute. Login, callback and logout have separate counters. Profile writes are counted per authenticated subject. |
| `AUTH_TRUSTED_PROXY_COUNT` | Number of trusted proxies appending to `X-Forwarded-For`. At zero, ignore all forwarding headers and share a counter per public auth route. With N trusted hops, use the Nth address from the right. Missing or invalid addresses share one counter. |

For host-run `bun dev`, `AUTH_KEYCLOAK_INTERNAL_ISSUER` must be reachable from
the host. The Compose `.env.example` value uses the `keycloak` service name and
is intended for the containerized app. External deployments set the public,
internal and token issuer variables to addresses appropriate for their routing;
the ID token's `iss` must match `AUTH_KEYCLOAK_TOKEN_ISSUER` exactly, including
scheme and any path prefix.

## Local Keycloak stand

The isolated CI stack uses `127.0.0.1:18081` for its own issuer and
`127.0.0.1:15001` for the application. It can run alongside development
without taking over the local realm or database.

1. Set the required auth values in the root `.env`. The default host port is
   `18080` to keep the ReportCollector Keycloak stand on `8080` separate. If
   `18080` is unavailable, choose a free `KEYCLOAK_PORT` and set
   `KEYCLOAK_HOSTNAME`, `AUTH_KEYCLOAK_PUBLIC_ISSUER` and
   `AUTH_KEYCLOAK_TOKEN_ISSUER` to the matching loopback address. Keep the
   internal issuer on `http://keycloak:8080/realms/docmasker` for the Compose
   front container.
2. Start PostgreSQL with `just db-stand`, then run `just seed`.
   The seed applies the application schema, starts the local Keycloak and
   creates the local test login described below. `just auth-stand` can also
   start Keycloak separately. Keycloak 26.6 imports realm `docmasker` and client
   `DocMasker` from `infra/keycloak/import/docmasker-realm.json`. The client
   secret placeholder is replaced inside the container from the environment;
   the secret is not stored in the realm file.
3. Run `just dev`. Open the exact `AUTH_APP_ORIGIN` in a browser.

The realm has two synthetic users for browser tests:

| Username | Password | Role |
|---|---|---|
| `docmasker-e2e-one` | `DocMasker-e2e-1!` | `user` |
| `docmasker-e2e-two` | `DocMasker-e2e-2!` | `user` |

In addition, `just seed` creates a local test user with both the username
and password set to the root `SUPPORT_MAIL` value. The account receives the
`user` role. Each subsequent `just seed` resets its password to that value.
An existing account that was not created by this seeder is left unchanged.
The script talks only to the loopback port of the local Keycloak stand and
does not print the login or password. Docker seed recipes continue to seed
only the database.

These accounts are for local testing. Production must use real Keycloak users
and must never import the local test realm.

## External Keycloak client

Create a confidential OpenID Connect client with Authorization Code flow,
PKCE S256, and the `openid profile email` scopes. Register exactly
`${AUTH_APP_ORIGIN}/api/auth/callback` as a redirect URI and the application
origin as a web origin. Configure the client secret only in `.env`. Set the
three issuer variables for the browser and server network paths, and verify
the actual ID-token `iss` before enabling access. No production hostname is
embedded in the repository.

## Diagnostics and data handling

- A login failure with an issuer error usually means the ID token's `iss` does
  not exactly match `AUTH_KEYCLOAK_TOKEN_ISSUER`; compare the scheme and path.
- A token exchange or UserInfo failure can mean the front container cannot
  reach `AUTH_KEYCLOAK_INTERNAL_ISSUER` or the client secret/auth method is
  incorrect.
- A redirect mismatch means the configured `AUTH_APP_ORIGIN` differs from the
  OIDC client's registered callback URI.
- The app records no ID/access tokens, claim values, passwords, documents or
  keys in logs or metrics. Keep logs and `.env` access-controlled.
- Next development request logging skips the callback URL because its query
  contains a short-lived authorization code and state.
- Auth routes are rate-limited in each front process. Configure the trusted
  proxy count only when forwarding headers are overwritten/appended by the
  known proxy chain; never trust a client-supplied forwarding header directly.
