---
title: Sessions and JWT
description: How admin and Content API authentication works with SessionManager, tokens, and configuration.
---

This page summarizes how authentication works in this repository for:

- Admin (back office)
- Content API via users-permissions plugin (UP)

It is intentionally concise for contributors working in the monorepo.

## SessionManager

Core provides a `SessionManager` that issues:

- Short‑lived access tokens (JWT, used in `Authorization: Bearer <token>`)
- Refresh/session tokens (JWT, stored/handled differently per origin)

Per-origin configuration is defined at bootstrap time with:

- `jwtSecret`
- `accessTokenLifespan` (seconds)
- `maxRefreshTokenLifespan`, `idleRefreshTokenLifespan` (seconds)
- `maxSessionLifespan`, `idleSessionLifespan` (seconds)

Each origin stores session rows in `admin::session` (hidden content-type) using the table/collection `strapi_sessions`, containing `userId`, `sessionId`, `deviceId`, `familyId`, `origin`, `expiresAt`, `absoluteExpiresAt`, `status`, `type`, `childId` and `metadata`.

### Public API (per origin)

- `generateRefreshToken(userId, deviceId?, { type?: 'refresh' | 'session', metadata? })`, returns `{ token, sessionId, familyId, absoluteExpiresAt }`
- `rotateRefreshToken(refreshToken)`
- `generateAccessToken(refreshToken)`
- `validateAccessToken(token)`
- `invalidateRefreshToken(userId, deviceId?)`
- `listSessions(userId)`, the active rows
- `revokeSessionById(userId, sessionId)`
- `isSessionActive(sessionId)`
- `findSession(sessionId)`, the row of this origin (any status) with its `familyId` resolved, or null
- `invalidateOtherFamilies(userId, keepFamilyId)`

### Login families

A login family is one login and every row a refresh rotates out of it. `generateRefreshToken`
gives the new row a random `familyId` (a UUID, server-generated, never taken from the client) and
returns it; `rotateRefreshToken` copies it onto the child. So the family names "the same login"
across refreshes, where the `sessionId` changes on every rotation and the client-supplied
`deviceId` can be shared by several logins.

Rows created before families existed have no `familyId`. Each is its own family, keyed by its own
`sessionId`, and a rotation of such a row gives the child that `sessionId` as its family.
`findSession` applies the same rule, so its `familyId` is always set.

`invalidateOtherFamilies(userId, keepFamilyId)` deletes every family of one user and origin but the
kept one, whatever the status of each row (a rotated row still backs the access tokens issued from
it until they expire, since `isSessionActive` does not read status). It is one `DELETE` statement
through the `SessionProvider`, so the other families go in one step, and it runs inside the caller's
transaction when there is one. It refuses an empty `userId` or family id rather than widen the
delete. The admin two-factor code signs other logins out with it (see
[Admin two-factor authentication](./12-admin-two-factor.md#signing-other-logins-out)).

### SessionProvider

The session manager reaches storage only through a `SessionProvider`. The default one,
`DatabaseSessionProvider`, queries `admin::session` with the query engine. Its methods: `create`,
`findBySessionId`, `findByUser`, `updateBySessionId`, `deleteBySessionId`, `deleteExpired`,
`deleteBy({ userId?, origin?, deviceId? })` and
`deleteOtherFamilies({ userId, origin, keepFamilyId })`. The family delete spells the null case out: `<>` never matches a null `familyId`, so a negated match would keep every row created
before families existed.

Locations:

- Core service: `packages/core/core/src/services/session-manager.ts`
- Types: `packages/core/types/src/modules/session-manager.ts`

## Admin authentication

Admin defines an origin `admin` with config under `admin.auth.sessions.*`.

- Login/Register/Reset password create a refresh/session token and set an httpOnly cookie `strapi_admin_refresh`.
- The response includes the short‑lived access token in `data.token`.
- Clients use `Authorization: Bearer <access token>` for subsequent admin requests.

Endpoints (admin server):

- `POST /admin/login`
- `POST /admin/register` and `POST /admin/register-admin`
- `POST /admin/reset-password`
- `POST /admin/access-token` — rotates the refresh cookie and returns `{ data: { token } }`
- `POST /admin/logout` — clears cookie and revokes refresh tokens; body may include `{ deviceId }` to revoke a single device family. The cookie is always cleared first. When revoking fails, the server logs it and answers 500, since the refresh session is still valid; the admin panel then still clears its state and leaves for the login page, and shows a warning that the server could not end the session. With no session manager the answer is 200.
- `GET /admin/users/me/sessions` — lists the current admin user's active sessions (device label, signed-in time, last used)
- `DELETE /admin/users/me/sessions/:sessionId` — revokes a single session owned by the current user
- `DELETE /admin/users/me/sessions` — revokes all sessions; query `?keepCurrent=true` preserves the session backing the current request ("log out of other devices")

Optional request fields on login/register:

- `deviceId` (UUID). When provided, enables device-scoped revocation.
- `rememberMe` (boolean). When true, uses the long-lived refresh family and sets a persistent cookie; otherwise uses session family (session cookie).

Configuration:

- `admin.auth.secret` — JWT secret for symmetric algorithms (HS256, HS384, HS512)
- `admin.auth.sessions.options.algorithm` — JWT algorithm (default: 'HS256')
- `admin.auth.sessions.options.privateKey` — Private key for asymmetric algorithms (RS256, RS512, ES256, etc.)
- `admin.auth.sessions.options.publicKey` — Public key for asymmetric algorithms (RS256, RS512, ES256, etc.)
- `admin.auth.sessions.options.*` — Any other JWT options (issuer, audience, subject, etc.)
- `admin.auth.sessions.accessTokenLifespan` (default 1800)
- `admin.auth.sessions.maxRefreshTokenLifespan` (default 30 days, or a user-set `expiresIn`)
- `admin.auth.sessions.idleRefreshTokenLifespan` (default 14 days)
- `admin.auth.sessions.maxSessionLifespan` (default 30 days, or a user-set `expiresIn`)
- `admin.auth.sessions.idleSessionLifespan` (default 2 hours)

**Deprecated:**

- `admin.auth.options.*` — Use `admin.auth.sessions.options.*` instead
- Cookie options:
  - `admin.auth.cookie.name` (default `jwtToken`) — name of the non-httpOnly access-token cookie used for session logins (when `rememberMe` is false) and EE SSO handoff. Rename to avoid collisions with another app on a shared parent domain that sets a `jwtToken` cookie. Requires an admin rebuild after change (value is inlined into the admin bundle at build time).
  - `admin.auth.cookie.domain` (or `admin.auth.domain`) — applied to `strapi_admin_refresh` and to the non-httpOnly access-token cookie written by the admin client (and EE SSO). Defaults to a host-only cookie when unset. Requires an admin rebuild after change (value is inlined into the admin bundle at build time). Set a parent domain to share the admin session across subdomains; leave unset to keep each host isolated.
  - `admin.auth.cookie.path`: when set, applied to `strapi_admin_refresh` and to the non-httpOnly access-token cookie written by the admin client (and EE SSO). When unset, the two cookies get different paths, both behind any `server.url` subpath: the access-token cookie uses the path the admin panel is served from (`admin.url`, so `/admin` by default), because only the panel reads it through `document.cookie`; `strapi_admin_refresh` uses the admin API path `/admin`, because only `POST /admin/access-token` and the other `/admin/*` auth routes read it, and those do not move with `admin.url`. A configured path that does not cover the admin API (for example `/dashboard`) is ignored for `strapi_admin_refresh`, with a warning, since the browser would never send the cookie to `/admin/access-token`. Requires an admin rebuild after change (value is inlined into the admin bundle at build time). Use a distinct path per instance when hosting multiple Strapis under the same parent domain.
  - `admin.auth.cookie.sameSite` (default `lax`) — applied to `strapi_admin_refresh`

Key files:

- Bootstrap/config: `packages/core/admin/server/src/bootstrap.ts`
- Routes: `packages/core/admin/server/src/routes/authentication.ts`, `packages/core/admin/server/src/routes/users.ts`
- Controllers: `packages/core/admin/server/src/controllers/authentication.ts`, `packages/core/admin/server/src/controllers/authenticated-session.ts`
- Strategy (Bearer access token validation): `packages/core/admin/server/src/strategies/admin.ts`

## Content API (users-permissions)

The users-permissions (UP) plugin supports two modes, controlled by `plugin::users-permissions.jwtManagement`:

- `legacy-support` (default): issues long‑lived `jwt` configured by `plugin::users-permissions.jwt`.
- `refresh`: uses `SessionManager` to issue short‑lived access tokens (`jwt`) and separate `refreshToken`.

When `jwtManagement` is `refresh`:

- Login/Register/Provider callback responses include `{ jwt, refreshToken }`.
- New endpoints:
  - `POST /api/auth/refresh` — body `{ refreshToken }`, returns `{ jwt }` and rotates the refresh token
  - `POST /api/auth/logout` — logs out the session backing the current request by default; optional body fields:
    - `{ scope: 'all' }` — revokes every session for the user (previous default behavior before session management)
    - `{ deviceId }` — revokes all sessions for a specific device family
  - `GET /api/auth/sessions` — lists the authenticated user's active sessions
  - `DELETE /api/auth/sessions/:sessionId` — revokes a single session owned by the authenticated user

Configuration keys:

- `plugin::users-permissions.jwtManagement`: `'legacy-support' | 'refresh'`
- `plugin::users-permissions.sessions.accessTokenLifespan`
- `plugin::users-permissions.sessions.maxRefreshTokenLifespan`
- `plugin::users-permissions.sessions.idleRefreshTokenLifespan`
  - `plugin::users-permissions.sessions.maxSessionLifespan`
  - `plugin::users-permissions.sessions.idleSessionLifespan`

Key files:

- Plugin bootstrap/config: `packages/plugins/users-permissions/server/src/bootstrap/index.js`, `packages/plugins/users-permissions/server/src/config.js`
- Controller: `packages/plugins/users-permissions/server/src/controllers/auth.js`
- Routes: `packages/plugins/users-permissions/server/src/routes/content-api/auth.js`
- JWT service: `packages/plugins/users-permissions/server/src/services/jwt.js`

## Session Revocation on Credential Changes

For security, **password changes and resets automatically invalidate all active refresh/session tokens** across all devices:

- **Admin**: When an admin user changes their password via `PUT /admin/users/me` (with `currentPassword` and `password`), all admin sessions are revoked, including the current session. The user must re-authenticate.
- **Admin**: When an admin sets another user's password via `PUT /admin/users/:id`, all of that user's admin sessions are revoked.
- **Admin**: When an admin resets their password via `POST /admin/reset-password`, all existing admin sessions are revoked before issuing a new session. With the `unstableAdminMfa` future flag on, an account with a second factor gets a login challenge instead: the new password is staged on it, and the password change and the session revocation happen only once the second factor passes (`resetPasswordWithMfa` and `commitStagedPasswordReset` in `server/src/services/auth.ts`, see [Admin two-factor authentication](./12-admin-two-factor.md)).
- **Content API (refresh mode)**: When a user changes their password via `POST /api/auth/change-password` or resets it via `POST /api/auth/reset-password`, all users-permissions sessions are revoked. A new refresh token is issued for the current request.

This behavior ensures that compromised refresh tokens cannot be used after a password change, mitigating persistent session hijacking attacks.

## Admin account credential changes

An admin account signs in with its email and password, so both endpoints that update an admin user treat these two fields apart from the rest of the profile. Resending the stored email (compared case-insensitively) is not a change and needs nothing.

`PUT /admin/users/me` (`controllers/authenticated-user.ts`):

- Changing the email or the password needs `currentPassword`, checked against the user's own password. With the `unstableAdminMfa` future flag on and the account enrolled in two-factor authentication, it also spends a step-up token for `users.me.credentials` in the `X-Strapi-Reauth` header, which the account obtains with its second factor (see [Second factor](#second-factor)). A `code` in the body is refused.
- An account with no local password signs in through its identity provider, which matches it by email. It cannot change its email from the profile (400 on `email`).
- `GET` and `PUT /admin/users/me` return `hasLocalPassword`, so the profile shows the email as read-only for such an account.

`PUT /admin/users/:id` (`controllers/user.ts`, and the EE controller that replaces it):

- Changing a user's email or password needs the acting admin's `currentPassword`. An acting admin with no local password has none to give.
- With two-factor authentication on (the `unstableAdminMfa` future flag and `admin.auth.mfa.enabled`), an acting admin who has a second factor also spends a step-up token for `users.credentials` naming the target user, in the `X-Strapi-Reauth` header. This applies on their own account as on anyone else's, so this route is no way around the profile's second factor. An acting admin with no local password spends the same token, obtained with a login under five minutes old, instead of acting on the session's authority. An acting admin with a password and no factor needs the password only. With the feature off this endpoint asks for no step-up.
- On their own account, an admin follows the profile's rules: an account with no local password cannot change its email.
- Only a super admin can change a super admin's email or password (403).
- With two-factor authentication on, a change to the user's roles is checked as a credential change: an admin token is refused (403), only a super admin can change a super admin's roles (403), the acting admin gives `currentPassword` (unless they have no local password) and spends the same `users.credentials` step-up when they have a second factor or no local password. Roles decide what the account may do, including whether two-factor authentication is required of it. Resending the stored roles, in any order, is not a change. With the feature off a role change is checked as before. The user page opens `CredentialChangeDialog` for a role change only with the feature on.

Both endpoints:

- A request authenticated by an admin token cannot change the email or the password (403). Its other fields still save.
- A changed email sends a notice to the previous address (`utils/email-changed-notice.ts`, template `config/email-templates/email-changed.ts`). The send does not block the response and never fails the update; the admin destroy hook waits (bounded) for sends still in flight.

The checks for `PUT /admin/users/:id` live in `server/src/utils/user-credential-change.ts`, which the CE and EE controllers share. The admin panel asks for the password before it saves: on the profile, `pages/Profile/EmailChangeDialog.tsx` confirms an email or password change with the current password, plus a `users.me.credentials` step-up when two-factor authentication is on and the account has it set up; on **Settings > Users**, `pages/Settings/pages/Users/components/CredentialChangeDialog.tsx` asks for the acting admin's password when a save changes the email or password, plus a `users.credentials` step-up naming the user when two-factor authentication is on and the acting admin has a second factor or no local password. With the feature off, the profile sends the current password alone and the user page skips the dialog for an admin with no local password. Both are built on `FormConfirmDialog`, `CurrentPasswordField` and the step-up client (`components/StepUp/`, see [Admin two-factor authentication](./12-admin-two-factor.md#step-up-re-authentication)); the token travels in the `X-Strapi-Reauth` header.

## Admin invitations

An admin created from **Settings > Users** (`POST /admin/users`, `admin::users.create`) gets an invitation (registration) token unless it is created without one (EE SSO registration, the first admin, `strapi admin:create-user` with a password). With two-factor authentication on, creating a user refuses an admin token (403) and, for an acting admin with a second factor or no local password, spends a `users.create` step-up (`checkUserCreation`, see [Admin two-factor authentication](./12-admin-two-factor.md#step-up-re-authentication)).

- The token is 20 random bytes in hex. `admin::user.registrationToken` stores only its sha256 hex digest, and the private `registrationTokenExpiresAt` stores its expiry. The plaintext is returned once, in the create response, which the panel turns into the invitation link (`/auth/register?registrationToken=...`).
- The lifetime is `admin.auth.registrationToken.expiresIn`: a number of seconds or a shorthand such as `'48h'` or `'7d'`, parsed like `admin.forgotPassword.expiresIn`. Default `'7d'`; an unset or invalid value falls back to it.
- `GET /admin/registration-info` and `POST /admin/register` look the token up by its hash and only while unexpired. An expired token gets the same answer as an unknown one. Registering clears the token and its expiry. With two-factor authentication on, `POST /admin/register` checks the refusals of password login on the invited user before it saves anything (see [Admin two-factor authentication](./12-admin-two-factor.md#login)).
- `POST /admin/users/:id/registration-token` issues a new link for a user whose invitation is pending (inactive, no local password, still holding a token, expired or not), returns the plaintext and the expiry once, and replaces the previous token, which stops working. A user created without an invitation or who has registered is refused (400), so a token only ever exists on a user who has never signed in. The route needs `admin::users.update`. Whoever holds the link can register as that user, so the request is treated as a credential change on the target (`checkInvitationLinkRegeneration` in `server/src/utils/user-credential-change.ts`): `admin::users.update` is checked against the target user, a request authenticated by an admin token is refused (403), only a super admin can issue a link for a super admin (403), and with two-factor authentication on, an acting admin with a second factor or no local password spends a `users.credentials` step-up naming the target. It is recorded in the audit log as `admin-user.invite.regenerate`.
- `GET /admin/users/:id` returns `isRegistrationPending`, never the token. The user edit page (`pages/Settings/pages/Users/components/RegenerateInvitationLink.tsx`) shows a **Regenerate invitation link** button for a pending user and the new link with a copy button.
- Tokens created before they were hashed are hashed in place on upgrade by the internal migration `admin::hash-registration-tokens` (`server/src/migrations/database/hash-registration-tokens.ts`), which also creates the expiry column (internal migrations run before the schema sync) and gives each pending invitation the default lifetime from the upgrade. It only touches rows with no expiry and never hashes a value that is already a sha256 digest.

## Notes

- Access tokens are always used in the `Authorization` header as `Bearer <token>`.
- Admin refresh tokens are stored in an httpOnly cookie and are not exposed to JavaScript.
- Device-bound sessions allow targeted logout by `deviceId`.
- Session list responses expose `lastActiveAt` as the timestamp of the last refresh-token rotation for that session (not per-request activity tracking).

## Second factor

Admin login can require a second factor behind the `unstableAdminMfa` future flag. Four pages cover
it:

- [Admin two-factor authentication](./12-admin-two-factor.md): TOTP enrolment, login, recovery codes
- [Admin 2FA enforcement](./13-admin-mfa-enforcement.md): enforcement modes, grace periods, locks
- [Admin trusted devices](./14-admin-trusted-devices.md): skipping the code on a known browser
- [Admin passkeys](./15-admin-passkeys.md): WebAuthn credentials as an additional second factor

Sensitive admin requests (factor changes, actions on another user's factor, security settings
downgrades and, with the feature on, email and password changes) spend a **step-up token**: a
single-use, 90-second token from `POST /admin/mfa/reauth`, sent in the `X-Strapi-Reauth` request
header and bound to the user, the login family, the action and the target user. See
[Step-up re-authentication](./12-admin-two-factor.md#step-up-re-authentication). The header is in
the default allowed headers of `strapi::cors` (`packages/core/core/src/middlewares/cors.ts`); a
deployment that serves the admin from another origin with its own `headers` list must add it.
With the feature on, the admin logs one warning at startup when a `strapi::cors` entry in
`config/middlewares` sets a `headers` list without it (`server/src/mfa/cors-check.ts`). An
admin API token cannot obtain a step-up token: the `admin::isSessionAuthenticated` policy refuses it
on every two-factor and security settings route (403), and a token whose owner is locked out of
two-factor authentication is refused at authentication (401).
