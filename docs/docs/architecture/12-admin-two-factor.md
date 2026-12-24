---
title: Admin two-factor authentication
description: 'How admin two-factor authentication works: factors, enrolment, login, step-up re-authentication, recovery codes, throttling, and the data it stores.'
---

Two-factor authentication (2FA) for the admin panel, built on TOTP (RFC 6238). This page covers the
base factor. Three related pages cover the rest:

- [Enforcement](./13-admin-mfa-enforcement.md): requiring 2FA, grace periods, locks
- [Trusted devices](./14-admin-trusted-devices.md): skipping the code on a known browser
- [Passkeys](./15-admin-passkeys.md): WebAuthn credentials as a second factor of their own

## Factors

The authenticator app (TOTP) and each passkey are separate factors, each its own
`admin::mfa-factor` row. Two notions of "has 2FA" follow:

- **Enrolled** (`isEnrolled`): the account holds at least one active factor of any type. This is
  the stored state, and it decides whether `/login` answers with a challenge, so turning passkeys
  off never drops a passkey-only account to password-only logins.
- **Usable** (`hasUsableFactor`, and `usableFactorUserIds` for a page of users): an active
  authenticator app, or an active passkey while passkeys are on and the deployment can run a
  ceremony. This decides whether enforcement is satisfied (see
  [Enforcement](./13-admin-mfa-enforcement.md)).

Recovery codes are a fallback, not a factor. They are issued with the authenticator app and
deleted when the account's last active factor goes. The password is always the first step: there
is no passwordless flow. The v1 profile starts every account with an authenticator app; a passkey
is added to an enrolled account, never as its first factor.

## Feature gating

The feature is off unless **both** of these are true:

1. The future flag `unstableAdminMfa` is enabled (see [Future Flags](./10-future-flags.md))
2. `admin.auth.mfa.enabled` is not `false` (it defaults to `true`)

```ts
// config/features.ts
export default {
  future: {
    unstableAdminMfa: true,
  },
};
```

The two switches work at different times.

**The future flag gates registration.** `server/src/mfa/index.ts` follows the Content Manager's
custom order (`content-manager/server/src/custom-order/index.ts`): its `register` and `bootstrap`
return early when `strapi.features.future.isEnabled('unstableAdminMfa')` is false
(`isMfaFlagOn`, `server/src/mfa/flag.ts`). With the flag off, the feature registers nothing:

- no route: the `/mfa/*`, `/security-settings*` and `/login/mfa*` routes live in a separate `mfa`
  router callback in `server/src/routes/index.ts`, which returns no route with the flag off. It is
  a separate key rather than a callback on the `admin` router, because `server/src/index.ts`
  deep-merges the EE routes into that one.
- `/reset-password` is exactly the route on develop. It is built by the `reset-password` router
  callback, which adds `admin::mfa-rate-limit` only with the flag on.
- no model: the eight internal models of the [data model](#data-model) are added to the model
  registry in `register`, before the database loads its schema, so with the flag off none of their
  tables is created and nothing can query them.
- no `admin::isMfaEnabled` or `admin::isSessionAuthenticated` policy and no `admin::mfa-rate-limit`
  middleware (`register`).
- no `security-settings.*` permission action, no `admin::user` lifecycle subscriber
  (`server/src/mfa/model-hooks.ts`), no `strapi_admin_mfa` entry in the persisted tables, no daily
  sweep and no boot reconcile (`bootstrap`).
- no EE audit-log events (`registerMfaAuditEvents` in `ee/server/src/index.ts`).
- no `core_store` write on an install that never turned the flag on (`syncFeatureState`, below).
- the CLI commands refuse to run (see [CLI](#cli)).

The services and controllers stay registered, as in custom order: nothing reaches a controller
without a route. A service method that an ungated path reaches checks the flag and returns before
it queries a two-factor model: `isEnrolled`, `enforce`, `claimRequestEvents` (the login paths),
`summariseUsers` and `requiredForUsers` (the users list and `admin:list-users`), `purgeUser`,
`clearTrustedDevices` and `clearGraceIfStale` (the `admin::user` lifecycles) and
`syncFeatureState` (the boot). Every query on a two-factor model goes through `createMfaQuery`
(`server/src/mfa/query.ts`), which throws an error naming the flag when it is off, so a path that
misses its check fails clearly rather than deep in the query engine.
`server/src/mfa/__tests__/flag-off.vitest.test.ts` calls each ungated entry point with the flag off
and a database that throws on any two-factor model.

The flag is read when the server starts. A test or script that turns it on must do so before the
register phase: the API suites write it to the app's config before boot (`scaffoldMfa` in
`tests/api/tests/core/admin/utils/mfa.ts`); setting it in a `bootstrap` hook is too late for
the routes and the policy.

**The kill switch gates requests.** With the flag on but `admin.auth.mfa.enabled: false`, the
routes exist and answer **404 before body validation**, so a disabled deployment does not
advertise the endpoints or leak validation messages. That is one registered policy,
`admin::isMfaEnabled` (`server/src/policies/isMfaEnabled.ts`), carried by every MFA route
including the three `/login/mfa*` ones and the security-settings pair. Being a policy is what puts
it ahead of body validation: validating first would answer 400 for a malformed body and 404 for a
well-formed one, and that difference is itself a feature-presence tell. It calls `isEnabled()` (in
`server/src/services/mfa-context.ts`, through the `admin::mfa` service) on every request. The future flag is read each time, but
`admin.auth.mfa` is read once and cached for the life of the process, so changing it needs a
restart, like any other file-based configuration. The `security-settings.*` actions also stay
unregistered while the kill switch is off; the roles' grants of them are kept
(`server/src/services/permission/dormant-actions.ts`).

`syncFeatureState` records in `core_store` (`mfa-feature-state`) whether the feature was enabled at
the last boot, so the boot that turns it back on can restart the grace clocks (see
[Enforcement](./13-admin-mfa-enforcement.md)). With the flag off it writes only when the stored
marker says `enabled: true`, to record the switch-off. An install that never turned the flag on
gets no write at all.

Turning `admin.auth.mfa.enabled` off does **not** delete enrolment data. Nobody is challenged and
nobody is locked out, and re-enabling restores the previous state. That is what makes it usable as
a kill switch.

**Admin API tokens are refused.** Every `/mfa/*` route that needs a login (the step-up included)
and every `/security-settings` route also carries `admin::isSessionAuthenticated`
(`server/src/policies/isSessionAuthenticated.ts`), right after `admin::isAuthenticatedAdmin`. It
answers a request authenticated by an admin API token with a 403 `PolicyError`: the token is valid,
but the factors, the step-up and the security policy belong to interactive logins. A 403 rather
than a 401 matches the admin token refusal on `PUT /users/me`. The three `/login/mfa*` routes do
not carry it: nobody is authenticated there yet. The routes test
(`server/src/routes/__tests__/mfa.vitest.test.ts`) pins it on every route.

**A locked owner's tokens stop working.** `authenticateAdminToken` (`server/src/services/api-token.ts`)
asks `mfa.isLocked` after its owner checks and answers 401 `Token owner is locked` while it holds.
`isLocked` decides as password login does: a stored lock counts only while enforcement is on, the
account is still required and it has no usable factor (see
[Enforcement](./13-admin-mfa-enforcement.md)). It writes nothing, costs one query for an account
with no lock and none while the feature is off. An unlock makes the tokens work again.

In the admin panel every two-factor query and UI is gated on
`window.strapi.future.isEnabled('unstableAdminMfa')` (`admin/src/utils/mfaFeature.ts`), so a build
without the flag makes no two-factor request. With the flag on, a 404 from a two-factor endpoint
means the server's kill switch (`admin.auth.mfa.enabled: false`) has the feature off.

## Step-up re-authentication

A sensitive request does not take a password and a code in its body. The caller first proves it is
still the account holder with `POST /admin/mfa/reauth`, and gets a short-lived token for one
action. The sensitive request carries that token in the `X-Strapi-Reauth` header and spends it.
The logic lives in `server/src/services/mfa-step-up.ts`, composed into the `admin::mfa` service
like the trusted devices.

| Endpoint                         | Body                                                                               | Returns                          |
| -------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------- |
| `POST /admin/mfa/reauth/options` | none                                                                               | `{ challengeToken, options }`    |
| `POST /admin/mfa/reauth`         | `{ action, subjectId?, method, code? \| password? \| challengeToken + assertion }` | `{ reauthToken, expiresIn: 90 }` |

Both are rate limited per account and route, like the login, and refused to an admin API token by
`admin::isSessionAuthenticated` (see [Feature gating](#feature-gating)): a step-up proves an
interactive login. The service refuses a token on its own as well (`familyOf` finds no login
family), which covers `PUT /users/me` and `PUT /users/:id`, the two consumers outside the policy.

**Which proof is accepted** depends on the account, never on the caller's choice. `/mfa/me`
reports the methods as `reauthMethods`:

- An account with an active factor steps up with a **second factor only**: a TOTP code
  (`method: 'totp'`), a recovery code (`'recovery'`) or a passkey (`'passkey'`). The password is
  refused with 400 `MFA_REAUTH_METHOD_NOT_ALLOWED`: a password-only step-up would be the stolen
  session plus a phished password that the second factor exists to stop.
- An account with no factor and a local password steps up with its **password** (`'password'`).
  This covers the first enrolment, a downgrade by an unenrolled administrator and actions on other
  users.
- An account with neither (SSO only) steps up with a **recent login** (`'recent-login'`): the login
  family began under five minutes ago (`RECENT_LOGIN_SECONDS`), the identity provider having just
  authenticated it. `/mfa/me` reports the deadline as `recentLoginUntil`. Later, the step-up answers
  403 `MFA_REAUTH_STALE_LOGIN` and the user signs in again. This replaces the old dead ends where an
  SSO-only organisation could not relax its settings or act on another user's factor.

A code is charged to the account's attempt counter like any other code check (see
[Throttling](#throttling)); a wrong password charges nothing, and the route limiter bounds it. A
passkey step-up first calls `/mfa/reauth/options`, which creates a `purpose: 'reauth'` challenge
bound to the user and the login family, then sends the assertion with that challenge token. A
login ceremony never accepts a `reauth` challenge, and a step-up never accepts a `login` one. This
is what makes passkeys work for step-up, and gives a passkey-only account a way to step up other
than a recovery code.

**The token** is 32 random bytes, base64url. Only its sha256 is stored, in an
`admin::mfa-step-up` row, with:

- the user, and the **login family** (`familyId`, see [Notices and events](#notices-and-events)),
  not the session row: a refresh rotates the session id inside the 90 seconds, and the token
  survives it;
- the `action` it authorises, one of the `StepUpAction` union in `shared/contracts/mfa.ts`;
- the `subjectId` of the user an action on another user targets. The actions on another user
  (`mfa.users.unlock`, `mfa.users.reset`, `mfa.users.passkeys.remove`, `users.credentials`)
  require it and the others refuse it;
- the `method`, for the audit trail, and an `expiresAt` 90 seconds out (`STEP_UP_TTL_SECONDS`).

**Spending** is one conditional `deleteMany` on the hash, user, family, action, subject and
`expiresAt > now`, whose affected-row count must be 1, so two requests cannot both spend a token.
A missing header is 400 `MFA_REAUTH_REQUIRED`; a token that is expired, spent or issued for
another user, login, action or subject is 403 `MFA_REAUTH_INVALID`. Both refusals carrying a code
are `PolicyError`s: the route's authorize step turns any other `ForbiddenError` thrown below it
into a bare 403 without the code. Controllers spend the token after the body is validated and
after every refusal that needs no proof, and before any change, so a malformed request does not
burn a token and a refused one changes nothing. `peekStepUp` checks a token without spending it.

The step-up is announced on the hub as `admin.mfa.reauth` with the method, action and subject, and
recorded by the EE audit log. It writes no notice row: a step-up changes nothing. Expired rows go
with the nightly sweep, and with their user through the foreign key.

**The actions and the routes that spend them:**

| Action                          | Route                                                                  |
| ------------------------------- | ---------------------------------------------------------------------- |
| `mfa.enrol`                     | `POST /mfa/enrol`                                                      |
| `mfa.recovery-codes.regenerate` | `POST /mfa/recovery-codes`                                             |
| `mfa.disable`                   | `POST /mfa/disable`                                                    |
| `mfa.totp.remove`               | `POST /mfa/totp/remove`                                                |
| `mfa.passkeys.add`              | checked by `POST /mfa/passkeys/options`, spent by `POST /mfa/passkeys` |
| `mfa.passkeys.remove`           | `POST /mfa/passkeys/remove`                                            |
| `mfa.users.unlock`              | `POST /mfa/users/:id/unlock`                                           |
| `mfa.users.reset`               | `POST /mfa/users/:id/reset`                                            |
| `mfa.users.passkeys.remove`     | `POST /mfa/users/:id/passkeys/remove`                                  |
| `security-settings.downgrade`   | `PUT /security-settings`, only when the save relaxes protection        |
| `users.me.credentials`          | `PUT /users/me` changing the email or password of an enrolled account  |
| `users.credentials`             | `PUT /users/:id` changing an email, a password or (feature on) roles   |
| `users.create`                  | `POST /users`, with the feature on; takes no subject                   |
| `sso.providers.options.update`  | `PUT /providers/options` (EE SSO settings), see below                  |

`PUT /providers/options` (EE, `ee/server/src/controllers/authentication.ts`) exists with the flag off,
so it does not carry the feature's policies. With two-factor authentication on, its handler refuses
an admin API token (403, as `admin::isSessionAuthenticated` would) and spends
`sso.providers.options.update` after the body is validated: `ssoLockedRoles` decides who is exempt
from two-factor authentication, and auto-registration hands out a role. Every caller steps up, with
whatever `reauthMethods` offers. The SSO settings page (`ee/admin/.../SingleSignOnPage.tsx`) opens a
`StepUpDialog` on save. With the feature off the route is unchanged. `PUT /users/:id` also counts a
role change as a credential change with the feature on (see
[Authentication](./08-authentication.md)).

The passkey options route only checks the token, so a cancelled browser prompt can be retried
with the same token while it lives; the register route spends it. The routes that spend a token
take no body of their own (the passkey routes take theirs), and a body that still carries a
`password` or a `code` is refused rather than ignored.

The credential changes keep the current password. `PUT /users/me` asks for `currentPassword` to
change the email or the password, and with two-factor authentication on, an enrolled account also
spends `users.me.credentials`. `PUT /users/:id` asks for the acting admin's `currentPassword`
(`utils/user-credential-change.ts`), and with the feature on it also spends `users.credentials`
naming the target when the acting admin has a second factor, on their own account as on anyone
else's. An acting admin with no local password spends it too, with a recent login, instead of
acting on the session alone. With the feature off neither route asks for a step-up. See
[Authentication](./08-authentication.md).

`POST /users` (`checkUserCreation` in `utils/user-credential-change.ts`, called by the CE and EE
controllers last before the save) is held to the same rules with the feature on: a new user
arrives with roles and usually an invitation link, which a role change and a new link on an
existing user are checked for. An admin API token is refused (403), and an acting admin with a
second factor or no local password spends `users.create`. That action takes no subject, as the
user has no id until it is created; being its own action, its token cannot be spent on an existing
user's credentials, nor the reverse. The invite modal (`NewUserForm.tsx`) opens a `StepUpDialog`
before it sends the request. With the feature off the route is unchanged, admin API tokens
included.

**CORS.** `X-Strapi-Reauth` is in the default allowed headers of `strapi::cors`. A deployment that
serves the admin from another origin and sets its own `headers` list must add it. The feature
bootstrap (`server/src/mfa/index.ts`) calls `warnIfCorsBlocksReauthHeader`
(`server/src/mfa/cors-check.ts`), which reads `config/middlewares` as core does and logs one warning
naming the header when a `strapi::cors` entry has a `headers` list (array or comma-separated
string) that has neither `X-Strapi-Reauth` (any case) nor `'*'`. A bare `'strapi::cors'` entry or one
with no `headers` keeps the default list and gets no warning. With the flag off nothing is checked.

**In the admin panel.** `admin/src/components/StepUp/useStepUp.ts` is the client side. A component
calls `useStepUp(action, { subjectId })` and renders `StepUpFields` inside its own dialog, so one
dialog both says what the action does and proves it is the user. `StepUpDialog` wraps both for a
plain confirmation. The fields offer only what `/mfa/me` reports in `reauthMethods`:

- one code field for an authenticator code or a recovery code (six digits are sent as `totp`,
  anything else as `recovery`), with "Use a passkey instead" when a passkey is offered;
- the passkey ceremony (`/mfa/reauth/options`, the browser prompt, then `/mfa/reauth`), offered
  only when the browser can run it, and first when the server lists it first;
- the password, for an account with no factor;
- nothing to type for a recent login, and "Sign in again" (a logout) once it is older than five
  minutes, or after a 403 `MFA_REAUTH_STALE_LOGIN`.

On submit, `requestToken()` returns a fresh token, which the caller sends at once through the
service mutation's `reauthToken` argument (it becomes the header) and then drops. The hook resets
the `/mfa/reauth` request as soon as it reads the token, so the token never stays in the store. A
refused request (for example 403 `MFA_REAUTH_INVALID`) shows in the step-up's error slot and the
next submit obtains a new token. `AddPasskeyDialog` is the one caller that keeps a token: after a
cancelled or failed browser prompt it retries with the same unspent token for up to a minute,
since the options route only checks it. With the feature off no component renders the step-up, and
an email or password change sends the current password alone.

## Enrolment

Three calls, in order. `secret`/`otpauthUri` and the recovery codes are each returned **exactly
once** and never again.

| Endpoint                             | Body or header                    | Returns                       |
| ------------------------------------ | --------------------------------- | ----------------------------- |
| `POST /admin/mfa/enrol`              | step-up `mfa.enrol` in the header | `{ secret, otpauthUri }`      |
| `POST /admin/mfa/enrol/verify`       | `{ code }`                        | `{ recoveryCodes, replaced }` |
| `POST /admin/mfa/recovery-codes/ack` | none                              | 204                           |

The step-up's method matrix decides what `/mfa/enrol` costs: an account with no factor steps up
with its password, and an account that already holds a factor (replacing the authenticator, or
adding one beside a passkey) steps up with a second factor, a passkey included. Before the token
is spent, `/mfa/enrol` refuses an account with no local password (`MFA_NO_LOCAL_PASSWORD`: its
identity provider owns its second factor) and a deployment without the encryption key.

The secret lands in a `pending` TOTP factor and is activated only by a successful
`/mfa/enrol/verify`, so an abandoned enrolment never leaves a half-enabled account. A new
`/mfa/enrol` replaces any pending factor. Verifying activates the pending factor and deletes the
previous active one in one transaction, so a user has at most one active TOTP factor. The replay
guard (`lastUsedStep`) carries over: the pending factor takes the step of the code that confirmed
it, which is never below the retired factor's watermark, so a code spent on either is refused on
the other. Every verify issues a fresh set of recovery codes, an app added beside a passkey
included.

A successful `/mfa/enrol/verify`, for a first enrolment as for a replacement, then signs out every
other login of the account and keeps the caller's (`confirmEnrolment` in
`server/src/services/mfa-totp.ts`, which uses the eviction `/mfa/disable` uses, see
[Signing other logins out](#signing-other-logins-out)). A session that predates the second factor,
or the authenticator it replaces, must not outlive it. A deployment without a session manager is
refused before the code is checked. Adding a passkey signs nobody out.

`/mfa/recovery-codes/ack` exists so the UI can stop nagging. `codesAcknowledged` on `/mfa/me`
reflects it.

## Login

`POST /admin/login` returns one of two shapes for a correct password:

- **Not enrolled,** or enrolled and presenting a valid trust cookie: the normal `Login.Response`
  with a session (see [Sessions and JWT](./08-authentication.md) and
  [Trusted devices](./14-admin-trusted-devices.md))
- **Enrolled:** `MfaChallengeResponse` instead, with **no cookie and no access token**

`POST /admin/reset-password` answers an enrolled account the same way. It never honours a trust
cookie: a reset is the classic second-factor bypass. It also does **not** change the password yet.
The controller calls the auth service's `resetPasswordWithMfa` (CE and EE each have one; EE adds
the SSO lock check), whose `completePasswordResetWithMfa` (`server/src/services/auth.ts`) consumes
the reset token, hashes the new password and returns it as `pendingPasswordHash`, which the
controller stores on the challenge row. The 2FA-unaware `resetPassword` and
`completePasswordReset` keep their earlier signatures (they return the updated user) for any other
caller, and refuse an enrolled account rather than set its password from the link alone; with the
future flag off they behave exactly as before.
Whichever login route consumes that challenge (`/login/mfa` or `/login/mfa/webauthn`) calls
`commitStagedPasswordReset`: it writes the password through `setPasswordHash` (which revokes the
trusted devices, as every password change does), ends every session and records the reset in the
audit log, before any trust is granted and before the new session is issued, non-persistent like
any reset. Until then the old password, the sessions and the trusts stand, so someone holding only
the mailbox can neither change the password nor sign the holder out. An abandoned staged reset
expires with its challenge; the link is spent either way.

An account that is not enrolled has no challenge to pass, so its reset commits the password at
once and then meets `enforce`. When that account is locked, the reset answers `MFA_LOCKED`
(403) with the new password already in place. The reset page (`ResetPassword.tsx`) then says the
password changed and the account is locked, and drops the form, whose link is spent.

`POST /admin/register` (completing an invitation) applies the same rules, but checks the refusals
before it saves anything, so a refused registration leaves the invitation usable. On the invited
user it calls `wouldRefuseSession` (`services/mfa-enforcement.ts`), a read-only version of
`enforce` that stamps and clears nothing: a stored lock, or a grace period that has run out
(`countExpiredGrace`), refuses with `MFA_LOCKED` (403). It judges the requirement as if the user
already had a local password (`assumeLocalPassword`), since registering saves one and the
no-local-password exemption stops applying. An invited user who already has an active factor is
refused (403): password login would answer with a challenge, and an invitation has no second
factor to stage the registration behind. Once the user is saved, `enforce` runs on the registered
user as on any login, and its grace period reaches the session. With the feature off, registration
is unchanged.

```jsonc
{
  "data": {
    "mfaRequired": true,
    "challengeToken": "...", // authorises exactly one follow-up call
    "expiresIn": 300,
    "trustedDeviceDays": 30, // or null; see Trusted devices
    "factors": { "totp": true, "passkey": true, "recoveryCode": true },
  },
}
```

`factors` (from `challengeFactors`, read before the challenge row is created) says which ways
through the challenge the account has: an active authenticator app, a passkey that is stored and
usable now (see [Passkeys](./15-admin-passkeys.md)), and unused recovery codes. `totp` is false for
an account whose only factor is a passkey: the challenge screen then asks for the passkey or a
recovery code, and only for a recovery code while its passkeys are not accepted. A TOTP-shaped code
on such an account is a wrong code, never a "secret unreadable" log line.

The caller then completes the challenge:

| Endpoint                                 | Body                                                                  | Notes                                        |
| ---------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------- |
| `POST /admin/login/mfa`                  | `{ challengeToken, code, deviceId?, rememberMe?, trustDevice? }`      | `code` is a TOTP code **or** a recovery code |
| `POST /admin/login/mfa/webauthn/options` | `{ challengeToken }`                                                  | Passkey ceremony, charges no attempt         |
| `POST /admin/login/mfa/webauthn`         | `{ challengeToken, assertion, trustDevice?, deviceId?, rememberMe? }` | Passkey assertion                            |

All three routes are `auth: false` and carry `admin::rateLimit`, keyed on the address with a ceiling of 50 because the body has no email. The challenge token is the only
credential on the follow-up call, and it is single-use. The row stores its sha256 (`sha256Hex`),
as trusted devices do, so a database read does not yield a usable token.

`deviceId` and `rememberMe` matter on the follow-up call, not just on `/login`: `issueSession`
reads both from that request body, so omitting them loses the user's "remember me" choice.

## Disabling

`POST /admin/mfa/disable` spends a step-up for `mfa.disable`, which an enrolled account obtains only
with a second factor: the session may be the thing that was taken. In order:

- It needs the session manager, and answers 500 without it, before any token is spent.
- It is refused with 403 `MFA_REQUIRED` while the policy requires the account, and with 400 for
  an account with no factor, also before any token is spent.
- On success it removes every factor (the authenticator app and the passkeys), the recovery codes
  and every trusted device, evicts the user's sessions on other devices while keeping the
  caller's, records `disabled`, and answers 204.

The service does all of it in one transaction (`disable` in `server/src/services/mfa-removal.ts`),
the eviction first: if the eviction or the event write fails, the factors, codes and trusted devices
stay where they were and nothing is announced. The notice goes out after the commit. Every removal
that can leave an account with no factor ends the same way inside its own transaction: the
authenticator app or the only passkey removed by the account holder (other devices signed out, the
caller's kept), and an administrator's removal of another user's passkeys or a reset (every session
of that user signed out). A deployment without the admin session origin is refused there too, so a
removal never commits without its eviction.

### Signing other logins out

Every eviction goes through the core session manager, never a query of `admin::session`
(`server/src/services/mfa-sessions.ts`). Keeping the caller signed in means keeping the caller's
**login family** (see [Notices and events](#notices-and-events)): `signOutOtherLogins` reads the
family from the caller's own session row (`findSession`), then
`invalidateOtherFamilies(userId, familyId)` deletes every other row of the user in one statement,
whatever its status. A rotation leaves the superseded row behind, and the auth strategy's
`isSessionActive` does not consult status, so the rotated rows of another login must go too. The
client-supplied `deviceId` plays no part: two logins sending the same `deviceId` are still two
families. With no caller session, or one that names no session of this user, every login is signed
out rather than guessed at.

### Removing the authenticator app

`POST /admin/mfa/totp/remove` spends a step-up for `mfa.totp.remove` and removes the authenticator
app, active and pending, and nothing else: the passkeys and recovery codes stay,
`authenticator_removed` is recorded and announced (and emailed). In order:

- Refused with 400 when there is no active app, or with `MFA_TOTP_ONLY_USABLE_FACTOR` while the
  passkeys left behind cannot be used to log in (passkeys off, or no relying party). Both run
  before the token is spent (`assertTotpRemovable`).
- When the app is the account's **last** factor it is `/mfa/disable`: refused with
  `MFA_REQUIRED` while the policy requires the account, and on success the recovery codes and
  trusted devices go, other devices are signed out and `disabled` is recorded, all inside the
  removal's transaction.

The same last-factor rule applies to the account's own passkey removal. The controller checks it
before anything is spent; the service decides again inside the removal's transaction
(`settleAfterFactorRemoval`), whose first statement locks the account's `admin::mfa-user-state` row
(`lockFactors`; not on SQLite, which runs one write transaction at a time). Two removals at once,
the app and the only passkey, therefore cannot leave a required account with no factor: the second
waits, sees the first's delete, and rolls back.

An administrator resets somebody else's factor through `POST /admin/mfa/users/:id/reset`. That
route refuses the caller's own id: on yourself it would be a cheaper `/mfa/disable`, with no
second factor and no `MFA_REQUIRED` check.

## Recovery codes

One row per code (`admin::mfa-recovery-code`), so consuming one is a row update rather than a
rewrite of a set. Codes are 10 Crockford base32 characters, bcrypt-hashed, single use.

`POST /admin/mfa/recovery-codes` replaces the whole set. It spends a step-up for
`mfa.recovery-codes.regenerate`, which an enrolled account obtains only with a second factor, and
is refused before the step-up for an account with no factor.

Recovery-code verification is deliberately independent of the encryption key: rotating
`ENCRYPTION_KEY` breaks TOTP (the secret can no longer be decrypted) but leaves recovery codes
working, which is the intended escape hatch.

## Throttling

Two tiers, both required. The per-challenge cap alone is bypassed by minting a fresh challenge
after a few guesses, which is why the account tier exists (NIST SP 800-63B).

| Tier          | Setting                                    | Default     | Effect when exceeded                           |
| ------------- | ------------------------------------------ | ----------- | ---------------------------------------------- |
| Per challenge | `maxChallengeAttempts`                     | 5           | The challenge reports `exhausted`              |
| Per account   | `maxUserAttempts` over `userAttemptWindow` | 10 per 900s | 429 on challenge create, `throttled` on verify |

The per-challenge tier is one conditional increment on the challenge row, `attempts = attempts + 1
WHERE id = ? AND attempts < maxChallengeAttempts`, run before the code is checked, on the login
code path and the passkey path alike (they share the counter). A request whose increment affects no
row is refused as `exhausted` and leaves the row alone: another request may have won the last
attempt and already spent its TOTP step or single-use recovery code, and must still be able to
consume the challenge. Nothing resets `attempts`, so an exhausted challenge never signs anyone in;
the winner's consume or the expiry sweep removes it.

The account tier is a counter on the account's `admin::mfa-user-state` row: `failedAttempts` and
`failedAttemptsWindowStartedAt`. It is durable across process restarts and shared by every
replica. A wrong **password** never charges it: a password step-up checks no factor, so a
password guess cannot burn the account holder's factor attempts. Enrolment verification
(`/mfa/enrol/verify`) and a code or passkey step-up charge the same counter.

Every path that verifies a factor (`verifyChallenge`, `assertFactor`, `completeEnrolment` and the
passkey `verifyAssertion`) goes through `reserveAttempt`, which counts the attempt before any code
is checked:

1. An expired window restarts: one `UPDATE` sets `failedAttempts = 0` and the window start to now
   where the window start is null or older than `userAttemptWindow`.
2. The window start is read back, then one conditional increment runs where `userId`, that window
   start and `failedAttempts < maxUserAttempts` all match. One affected row means the attempt is
   reserved. The database serialises the increments of one row, so a burst cannot verify more than
   `maxUserAttempts` codes in a window. If a restart lands between the read and the increment, the
   increment matches nothing and the reservation reads again.

Each statement is one autocommit `UPDATE` on one row, so it holds the row lock only for that
statement. A factor removal that holds the same row with `lockFactors` makes it wait, but cannot
deadlock with it. The state row is created on first use, outside any transaction.

The caller then settles the reservation:

- A wrong login code (or passkey) keeps the attempt, writes one `challenge_failed` notice row and
  emits the hub event, so the account holder still learns that someone has the password.
- A wrong setup code keeps the attempt and emits the hub event, which the audit log records. It
  writes no row: a typo while scanning the QR code is not a security event, so it never reaches the
  security notice or the events list.
- Any other outcome (a success, an exhausted challenge, an error) gives the attempt back with a
  decrement where `failedAttempts > 0`, bound to the window the attempt was counted in. A refund
  that lands after the window restarted does nothing, so it cannot lower the new window's count. A
  successful login writes no row.

The window is **fixed**, not rolling: it starts at the first attempt after the previous window
expired, and the count restarts when it ends. Up to `maxUserAttempts` failures at the end of one
window and as many at the start of the next can land close together. `isAccountThrottled` reads
the counter on paths that verify nothing, such as creating a challenge or the passkey options.

The routes that verify a password or a code also carry `admin::rateLimit`. On the authenticated
ones the route config passes `keyGenerator: accountRateLimitKey` (`server/src/middlewares/mfa-rate-limit.ts`),
so the limiter keys on the account and the route pattern: administrators behind one address do not
share a bucket and a parameter in the path does not buy a fresh one. Without a session it keys on
the email in the body, the path and the address, as on `/login`. With the flag on, `/reset-password`
carries `admin::mfa-rate-limit`, the same limiter applied only while the kill switch leaves the
feature on, because that route exists without it. With the flag off the route carries no limiter.

## Configuration

All keys live under `admin.auth.mfa` in `config/admin.(js|ts)`.

| Key                                  | Default   | Notes                                                      |
| ------------------------------------ | --------- | ---------------------------------------------------------- |
| `enabled`                            | `true`    | Kill switch. Leaves enrolment data intact                  |
| `digits`                             | `6`       | Must be 6, 7 or 8; anything else falls back with a warning |
| `step`                               | `30`      | Seconds per TOTP step                                      |
| `window.back` / `window.forward`     | `1` / `0` | Steps of clock skew tolerated                              |
| `challengeTtl`                       | `300`     | Seconds a challenge stays usable                           |
| `maxChallengeAttempts`               | `5`       | Per-challenge guesses                                      |
| `maxUserAttempts`                    | `10`      | Account-scoped failures                                    |
| `userAttemptWindow`                  | `900`     | Length in seconds of the fixed account attempt window      |
| `recoveryCodeCount`                  | `10`      | Codes minted per set                                       |
| `issuer`                             | app name  | Shown in the authenticator app                             |
| `emailTemplate`                      | built-in  | `{ subject, text, html }` for the "settings changed" mail  |
| `webauthn.rpId` / `webauthn.origins` | derived   | See [Passkeys](./15-admin-passkeys.md)                     |

`validateMfaConfig` (`server/src/config/mfa.ts`) applies one rule consistently: values that would
break authenticator interoperability or lock everyone out fall back to the default with a warning;
values that merely weaken security are **honoured** with a warning, because that is the operator's
call. A non-object `admin.auth.mfa` (a string, an array) is replaced with the defaults rather than
spread into indexed keys.

Enrolment needs `admin.secrets.encryptionKey` (`ENCRYPTION_KEY`). Without it, enabling 2FA fails
with an explicit error rather than storing a plaintext secret.

## Data model

The feature stores everything in eight **internal models** (`server/src/mfa/models/`), not content
types: they are never exposed through the Content Manager, the Content-Type Builder or the content
APIs, and they get no `documentId`, locale or publication columns. They are registered only with
the future flag on (see [Feature gating](#feature-gating)). `admin::user` and `admin::role` carry
no two-factor column.

| UID                           | Table                                | Holds                                                                                        |
| ----------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `admin::mfa-factor`           | `strapi_admin_mfa_factors`           | One row per factor: the TOTP authenticator (`type: totp`) and each passkey (`type: passkey`) |
| `admin::mfa-user-state`       | `strapi_admin_mfa_user_states`       | At most one row per user: enforcement stamps, the attempt counter, pending passkey ceremony  |
| `admin::mfa-role-requirement` | `strapi_admin_mfa_role_requirements` | The roles `optional` enforcement requires, see [Enforcement](./13-admin-mfa-enforcement.md)  |
| `admin::mfa-recovery-code`    | `strapi_admin_mfa_recovery_codes`    | One row per code, bcrypt-hashed                                                              |
| `admin::mfa-challenge`        | `strapi_admin_mfa_challenges`        | Pending challenges. Grants no access on its own                                              |
| `admin::mfa-event`            | `strapi_admin_mfa_events`            | In-app notices                                                                               |
| `admin::mfa-trusted-device`   | `strapi_admin_mfa_trusted_devices`   | See [Trusted devices](./14-admin-trusted-devices.md)                                         |
| `admin::mfa-step-up`          | `strapi_admin_mfa_step_ups`          | Step-up tokens, sha256 only. See [Step-up re-authentication](#step-up-re-authentication)     |

The `admin::` uid prefix keeps every model in the data transfer's protected set, and the
`strapi_admin_mfa_` table prefix keeps every table in the persisted tables (below).

**Data transfer.** The models are not content types, so no export streams them. The protected set
(`getProtectedTransferUIDs`) is added to the restore `exclude` list by the CLI
(`parseRestoreFromOptions`, for `strapi import` and `strapi transfer` into the local instance) and by
a remote push (`normalizeRemoteRestoreOptions`), so a restore keeps the destination's rows: its own
admin users keep their factors, recovery codes and locks. See the
[local destination](../packages/core/data-transfer/02-providers/04-local-strapi/02-destination.md#excluded-models).
The configuration stage does not touch the destination's two-factor policy either:
`getProtectedCoreStoreKeys` (`transfer-policy.ts`) lists `core_admin_security-settings` (enforcement
mode, grace days, trusted devices, passkeys) and `core_admin_mfa-feature-state` always, and
`core_admin_auth` (SSO settings, whose SSO-locked roles exempt users from two-factor authentication)
when the destination runs with the flag on. The restore neither clears nor writes them, for a remote
push, an import and a local transfer alike, so the policy changes only through the admin, with its
permissions and step-up. The first two exist only on an install that ran the flag. With the flag on,
a streamed key with a character outside the ones Strapi's own keys use is skipped; with it off, only an
ASCII key whose letters and digits match a two-factor policy key is skipped. See the local destination page for the rules.

**`admin::mfa-factor`.** `status` is `pending` or `active`. A TOTP row holds the encrypted secret
(`secret`) and the replay guard (`lastUsedStep`, a `biginteger` that some dialects read back as a
string). A passkey row holds `credentialId` (unique across the table), `publicKey`, `counter`,
`transports`, `name` and the authenticator's details (`aaguid`, `deviceType`, `backupEligible`,
`backedUp`; see [Passkeys](./15-admin-passkeys.md)). `activatedAt` is when the factor became active.
An account is **enrolled** (`isEnrolled`) when it has an active factor of any type (see
[Factors](#factors)). Passkey registration requires an enrolled account (`PASSKEY_NEEDS_ENROLMENT`),
so a passkey is never the first factor.

**`admin::mfa-user-state`.** `graceUntil` and `lockedAt` are the enforcement stamps. The
`passkeyRegistrationChallenge` columns hold the one pending passkey registration. The row is created
the first time something needs it (`ensureState`: an insert, and a re-read when a concurrent first
use won the unique `user_id`). `webauthnUserHandle` is the account's random WebAuthn user handle
(see [Passkeys](./15-admin-passkeys.md)). `failedAttempts` and `failedAttemptsWindowStartedAt`
are the account attempt counter (see [Throttling](#throttling)).

**What the API shows.** `GET /admin/users[/:id]` and `GET /admin/mfa/me` keep their response
fields. `summariseUsers` computes them for a page of users with two queries: `mfaEnabledAt` (and
`/mfa/me`'s `enabledAt`) is the `activatedAt` of the earliest active factor, and `mfaGraceUntil`
and `mfaLockedAt` come from the user state. `mfaFactors` (`{ totp, passkeys }`, the stored passkeys
whatever the policy says) goes with the rest of the state to callers holding
`admin::users.update`; the users list and the user edit page show it.

**User ids and foreign keys.** Every `userId` is an unsigned integer with a foreign key to
`admin_users(id)` and `ON DELETE CASCADE` (`roleId` references `admin_roles(id)` the same way), so
a user's rows go with the user even while the flag is off and the `admin::user` lifecycles that
purge them are not subscribed. The schema builder creates the keys from each model's
`foreignKeys`. On SQLite the cascade needs `PRAGMA foreign_keys`, which the dialect turns on for
every connection; `tests/api/tests/core/admin/admin-mfa-models.api-test.ts` deletes a user and a role
row directly and checks the cascade. `purgeUser` still deletes the rows on a user delete with the
flag on, so the delete does not depend on the database enforcing the keys.

With the flag on, the feature's bootstrap adds every `strapi_admin_mfa*` table to the persisted
tables, the way the admin bootstrap does for `strapi_audit_logs`. A boot with the flag off, or a
rollback to a version without this feature, then keeps the tables instead of dropping them. The
rows of a user deleted meanwhile go with the foreign keys.

At every boot with the feature on, `reconcileOrphanedRows` deletes the factors, user state,
events and step-up tokens of users that no longer exist (for a database where the cascade did not fire), then the
recovery codes, challenges and trusted devices of users with no active factor. A first enrolment
(no active factor before it) also deletes the user's trusted devices, passkeys and challenges, and
the recovery codes are replaced as a set, so nothing from an earlier enrolment survives into the new
one. A replacement of the authenticator keeps the passkeys and clears only the trusted devices. An
app added beside a passkey keeps both.

**Dev databases from earlier builds of this branch.** Nothing has shipped, so there is no
migration. A database that ran an earlier build keeps its `strapi_admin_mfa_*` tables (they are
persisted), including `strapi_admin_mfa_passkeys`, which nothing uses any more, and an earlier
`user_id` column was a string, which PostgreSQL cannot convert to an integer while rows exist.
Reset such a database, or drop the `strapi_admin_mfa_*` tables and remove them from the
`persisted_tables` entry in `strapi_core_store_settings`. The `mfa_*` columns on `admin_users` and
`mfa_required` on `admin_roles` are dropped by the next boot.

Expired challenge, step-up and trusted-device rows are swept at bootstrap and again daily at 03:30
(`bootstrap` in `server/src/services/mfa-maintenance.ts`, called from the feature's bootstrap in `server/src/mfa/index.ts`, through `strapi.cron.add`). The sweep is wrapped in a `try`/`catch` so
cleanup can never stop the admin booting. Nothing about the security of the flow depends on the
sweep having run: expired rows are rejected on read. The three tables index `expires_at`, so the
sweep does not read the whole table to find the expired set.

Every instance runs the sweep. In a deployment with several replicas they all issue the same
`DELETE` at boot and at 03:30. The delete is idempotent, so this is not a correctness problem, but
it is one statement per replica against the same three tables at the same moment.

## Notices and events

Two functions record what happens, `recordEvent` (`server/src/services/mfa-events.ts`) and `notify`
(`server/src/services/mfa-notices.ts`):

- `recordEvent` writes an `admin::mfa-event` row, and prunes the user's oldest rows past a soft cap
  when no transaction is open.
- `notify` emits `admin.mfa.<type>` on the event hub, with `_` replaced by `.` (so
  `challenge_failed` becomes `admin.mfa.challenge.failed`). It emails the account holder only for
  `enabled`, `disabled`, `reset`, `authenticator_replaced` and `authenticator_removed`.
  `trusted_device_used` and
  `passkey_used` are emitted with no row.

Each row records, in its `familyId` column, the **login family** of the request that caused it.
A family is one login and every session a refresh rotates out of it: the core session manager
gives every login a random `familyId` and copies it onto every rotated child (see
[Sessions and JWT](./08-authentication.md#login-families)). `issueSession` (and the EE SSO callback)
store the `loginAt` time, and `authMethod: 'sso'` for an SSO login, in the session's `metadata`
(`buildAdminSessionMetadata` in `shared/utils/session-auth.ts`); `sessionFamilyOf` reads the
family from the row's `familyId`, never from `metadata`. Keying on the session id instead stopped a
login recognising its own events after its first refresh. The family id is server-generated,
unlike the client-supplied `deviceId`. Sessions from before families existed are their own family.
A login has no session yet while it writes its rows (a recovery code used, a device trusted), so
`issueSession` returns the new `familyId` (from `generateRefreshToken`) and the authentication controller's `issueAdminSession` passes it to
`claimRequestEvents`, which hands those rows to the family it just started. System and
administrator events (grace started, locked, unlocked, reset) carry no family.

`GET /admin/mfa/notices` returns the caller's unseen rows, newest first, minus the rows the
caller's own login family caused: it already knows. `POST /admin/mfa/notices/seen` marks them
(an absent `ids` marks all of the caller's, and it is always scoped to rows the caller owns), with
two limits:

- It skips the caller's own family's rows, so clearing notices on one device never hides that
  device's actions from the others.
- While another live login of the user began **before** the caller's, it marks only rows created
  at or after the caller's own `loginAt`. Otherwise an attacker who signs in beside the holder could
  dismiss the evidence of their arrival (their failed codes, recorded before their session existed)
  before the holder's session ever showed it. When no older login is live, nobody else could have
  seen the older rows, so the caller may clear them; without that, a notice recorded while nobody
  was signed in could never go away. A forgotten old session on another device therefore keeps the
  older notices up until it is revoked from the sessions list.

Notice `metadata` is limited to neutral context and never carries a code, a secret or an otpauth
URI.

`GET /admin/mfa/events` (`recentEvents`) feeds the profile's "Recent security events": the
newest 20 rows, seen or not, **including** the caller's own family's, because the profile is the
account's history (a recovery-code login or a passkey added from this login belongs there). Each row
carries `isNew`, which is the notices rule (unseen and not from the caller's family), and drives
the "New" badge. It also carries `canMarkSeen`, which is `markEventsSeen`'s rule: `isNew`, and, while
an older login of the user is live, created after the caller's login began. The profile offers
"Mark all as seen" only while some row has `canMarkSeen`, so the button never clears nothing.
Reading `/mfa/notices` there hid exactly those own-login events.

`recovery_codes_issued` is the acknowledgement marker (its `seenAt` means "codes saved"), written on
enrolment and on every regeneration, so it is never a notice. A regeneration also records its own
`recovery_codes_regenerated` row from the controller, which is a notice ("New recovery codes were
generated"); enrolment does not, because it already records `enabled` or `authenticator_replaced`.
`recovery_codes_regenerated` is also announced on the hub, as `admin.mfa.recovery.codes.regenerated`,
so the EE audit log records it. Like `passkey_registered`, it is not emailed: it needs the password
and a live second factor, and it does not change the factor itself.

In the admin panel, `MfaBanners` renders the global banners above all navigation, edge to edge, as
full-width strips (`GlobalBanner`, not the card-shaped `Alert`): the grace banner first, the
security notice under it. The authenticated layout is a `100dvh` column, banners first, and the
navigation and content row takes the rest. The stack publishes its height as
`--strapi-global-banners-height` on the root element (`GLOBAL_BANNERS_HEIGHT` in
`constants/theme.ts`), and the toaster, the sticky page header, the desktop navigation height and
the mobile burger menu offset by it, so none of them covers the banners. The variable falls back to
`0px` when no stack is mounted, so a build without the feature lays out as before. Below the `large`
breakpoint a strip is compact: tighter padding and gap, and title, text and action link flow inline
as one run of text instead of one line each. From `large` up it is the wrapping flex row.
Below `large` the two banners also switch to short copy (chosen with `useIsDesktop`, so only one
version is in the DOM): the grace banner reads "Two-factor authentication required by Dec 5" (the
year only when it is not the current one) with a "Set up" link, and the security notice reads "2 new
security events" with a "Review" link and its close button.

`MfaNotices` turns the unseen rows into one notice per load, whose "profile page" links to the
profile, and closing it marks those rows seen. Its colour follows severity: `warning` when any
unseen row is risky, otherwise `default`, per `MFA_NOTICE_SEVERITY` in `utils/mfaNoticeSeverity.ts`.
`enabled` counts as risky (the feed never shows the caller's own enrolment, so it means another login
enrolled the account) and `locked` as info (only ever seen next to the `unlocked` that ended it). It
never shows on the profile page itself, which lists the same rows in its two-factor section with
its own "Mark all as seen". Arriving there hides the notice without marking anything seen.

The EE audit log records the fifteen hub events of `MFA_NOTICE_EVENTS`, plus `admin.mfa.reauth`,
`admin.auth.mfa_required` and `admin.security-settings.update`, on the standard shape. They are registered through
`registerEvent` in `server/src/audit-logs/mfa.ts`, only with the future flag on. The actor is the session user when there is one
and `unknown` when there is not, as on `/login/mfa`, and the account the event concerns is the
`resource`. Attributing a sessionless row to the account holder would put a failed guess by an
attacker on the victim's name. A settings save records only the fields that changed, as
`{ before, after }`.

The errors a user can hit carry a stable `details.code` (`shared/utils/mfa-error-codes.ts`), which
the admin panel maps to a translated message. The English server message is the fallback.

## CLI

Two commands, for the case where an admin can no longer get in. Each takes `-e, --email`, which is
trimmed and lowercased before the lookup, as admin emails are stored. With the feature on,
`admin:list-users` adds a 2FA column (`enrolled`, `required` with any grace deadline, `locked`, or
`-`), from the same `requiredForUsers` call as the panel's user list.

```bash
strapi admin:reset-user-mfa -e user@example.com   # clear their second factor (alias: admin:reset-mfa)
strapi admin:unlock-user-mfa -e user@example.com  # lift an enforcement lock (alias: admin:unlock-mfa)
```

Both commands are registered whatever the flag, because commander registers commands before the
application configuration can be read. Right after loading the application, each exits with code
1 and ``Two-factor authentication is not enabled (future flag `unstableAdminMfa`).`` when the flag is
off, before it reads any model.

`reset-user-mfa` and `unlock-user-mfa` are deliberately separate: a reset clears the factor but
does **not** lift an enforcement lock, and an unlock restarts the grace period without touching the
factor.

The reset is also available in the panel, on the user edit page, as `POST
/admin/mfa/users/:id/reset` behind `admin::users.update` (see
[Enforcement](./13-admin-mfa-enforcement.md)). Both call the same service method. The CLI exists
for when nobody can sign in at all; the panel action for the ordinary case of one user who lost
their authenticator.

## Status endpoint

`GET /admin/mfa/me` is the one call the admin UI polls for state. It never carries the secret, an
otpauth URI or a recovery code:

```jsonc
{
  "data": {
    "enabled": true,
    "enabledAt": "...",
    "recoveryCodesRemaining": 8,
    "codesAcknowledged": true,
    "required": false, // policy requires this account to enrol
    "graceUntil": null, // ISO deadline of a running grace period
    "trustedDevicesEnabled": true,
    "passkeysEnabled": true,
    "hasLocalPassword": true, // false for an SSO-only administrator
    "reauthMethods": ["passkey", "totp", "recovery"], // how this login can step up now
    "recentLoginUntil": null, // ISO deadline of `recent-login`, for an SSO-only account
    "factors": {
      "totp": { "enabledAt": "..." }, // null when the account has no authenticator app
      "passkeys": 2, // stored, whatever the policy says
      "passkeysUsable": true, // the policy is on and a ceremony can run
    },
  },
}
```

`enabled` is "has at least one active factor"; `factors` says which. The profile uses it to offer
"Remove authenticator app" while usable passkeys remain, "Set up authenticator app" to an account
whose only factor is a passkey, and a line saying kept passkeys work again once the organisation
turns passkeys back on.

The handler is one call, `describeAccount` (`server/src/services/mfa-profile.ts`). It reads the
`security-settings` document once, the account's active factor rows once and its state row once,
then derives every field from them and hands what it read to the step-up description, which would
otherwise read the factors again. For an enrolled account that is six reads (policy, factors,
state row, session family, recovery-code count, acknowledgement marker), plus the role reads
`isMfaRequiredFor` needs under `optional` enforcement or with SSO-locked roles. The separate
helpers it replaced took sixteen for the same account: the policy document four times, the factors
six times, and the account row once more.

## Key files

Server:

- Service: `packages/core/admin/server/src/services/mfa.ts`, a thin facade that builds the
  two-factor modules and returns the `admin::mfa` surface, so policy and enrolment invariants hold
  for every caller. One module per concern, all in `server/src/services/`:
  - `mfa-context.ts`: config, the feature switch, the model queries, the account state row
  - `mfa-types.ts`: the shared types and constants
  - `mfa-sessions.ts`: session family reads and every eviction, through the session manager
  - `mfa-notices.ts` (hub events and emails) and `mfa-events.ts` (notice and history rows)
  - `mfa-attempts.ts` (the per-account attempt limit) and `mfa-recovery-codes.ts`
  - `mfa-factors.ts` (which factors an account holds and can use)
  - `mfa-requirement.ts` (who the policy requires) and `mfa-enforcement.ts` (grace, lock, unlock)
  - `mfa-totp.ts` (the authenticator app and enrolment) and `mfa-challenges.ts` (the login
    challenge, code and password checks)
  - `mfa-removal.ts` (disable, factor removal, reset, purge)
  - `mfa-profile.ts` (`GET /mfa/me`, from one read of the policy, the factors and the state row)
  - `mfa-maintenance.ts` (boot housekeeping and the daily sweep)
  - `mfa-step-up.ts`, `mfa-trusted-devices.ts`, `mfa-passkeys.ts` and `mfa-passkeys-rp.ts`
- Policy reader: `packages/core/admin/server/src/mfa/settings.ts` (the `security-settings`
  document, read once by `readSecurityPolicy`) over `mfa/admin-store.ts` (the admin `core_store`
  keys the feature uses, read and written by exact key, see [Enforcement](./13-admin-mfa-enforcement.md))
- Token hashing: `packages/core/admin/server/src/utils/hash.ts` (`sha256Hex`, `hmacSha256Hex`)
- TOTP and recovery-code primitives: `packages/core/admin/server/src/utils/totp.ts`, internal to
  the admin server
- Config validation: `packages/core/admin/server/src/config/mfa.ts`
- Controllers: `packages/core/admin/server/src/controllers/mfa.ts`,
  `controllers/authentication.ts`
- Registration behind the flag: `packages/core/admin/server/src/mfa/index.ts` (`flag.ts`,
  `model-hooks.ts`)
- Routes: `packages/core/admin/server/src/routes/mfa.ts`, `routes/login-mfa.ts`,
  `routes/security-settings.ts`, `routes/reset-password.ts`, wired in `routes/index.ts`
- Validation: `packages/core/admin/server/src/validation/authentication/mfa.ts`
- Contracts: `packages/core/admin/shared/contracts/mfa.ts`
- CLI: `packages/core/strapi/src/cli/commands/admin/{reset-user-mfa,unlock-user-mfa}.ts`, plus the 2FA column in
  `list-users.ts`

Admin panel:

- Data layer: `packages/core/admin/admin/src/services/mfa.ts`
- Step-up: `packages/core/admin/admin/src/components/StepUp/{useStepUp.ts,StepUpFields.tsx,StepUpDialog.tsx}`
- Profile: `packages/core/admin/admin/src/pages/Profile/TwoFactorSection.tsx`
- Login: `packages/core/admin/admin/src/pages/Auth/components/MfaChallenge.tsx`. The login and
  challenge pages reach the second-factor login through `useMfaLogin` (`features/Auth.tsx`), an
  internal context beside `useAuth`, so the published `AuthContextValue` keeps its earlier shape:
  its `login` is not typed for a challenge, and persists no session when it gets one.
- Notices: `packages/core/admin/admin/src/features/MfaNotices.tsx`

## Tests

| Kind           | Location                                                                                                                                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit (server)  | `packages/core/admin/server/src/services/__tests__/mfa.vitest.test.ts`, `mfa-step-up.vitest.test.ts`, `controllers/__tests__/mfa.vitest.test.ts`                                                                                                                                                              |
| Unit (admin)   | `packages/core/admin/admin/src/**/tests/` beside each component                                                                                                                                                                                                                                               |
| API            | `tests/api/tests/core/admin/admin-mfa-*.api-test.ts`: TOTP, step-up (`admin-mfa-reauth`), enforcement, trusted devices, passkeys (incl. real cryptography), throttling, concurrency, models, credential changes, admin API token refusals and eviction (`admin-mfa-session-guards`), flag off and flag switch |
| E2E            | `tests/ui/tests/admin/mfa-{totp,enforcement,trusted-devices,passkeys}.ui-test.ts`, on the `admin-mfa` app variant                                                                                                                                                                                             |
| Shared helpers | `tests/shared/src/totp.ts` (independent TOTP generation, both suites), `tests/ui/fixtures/mfa.ts` and the page objects of `tests/ui/pages` (ui), `tests/api/tests/core/admin/utils/{mfa,software-authenticator}.ts` (API)                                                                                     |

The ui specs run on the `admin-mfa` app variant of `tests/ui` (`setup/app-variants.ts`), whose
config turns the future flag on. The flag is baked into the admin bundle at build time, so the
variant has an admin build of its own, which the first worker that needs it builds. The specs drive
through the panel what they are about and set up the rest over the admin API (`enrolTotp`,
`expireMfaGrace`). A TOTP step is spent once per account, and the server also accepts the previous
step, so an enrolment verified with the code of the previous step (`totpFor(secret, { stepsAgo: 1 })`)
leaves the current step free: no spec waits for the next step, and recovery codes stand in where a
spec needs more codes than that. The passkey spec opens the panel on `localhost`; see
[Passkeys](./15-admin-passkeys.md).

The API suites (`tests/api`) run one app per file, and the flag is off unless the suite
turns it on. Every `admin-mfa-*` API suite turns it on in its app's config before boot
(`setupMfaApp` in `utils/mfa.ts`), except `admin-mfa-flag-off.api-test.ts`, which pins it off and
checks that nothing of the feature is registered, and `admin-mfa-flag-toggle.api-test.ts`, which
restarts its server with the flag switched over one database. Suites that do not touch MFA (such
as `admin-permission`) therefore see the feature off, including the absence of the
security-settings permissions. What the old suites did with `strapi` in the test process goes
through the server script `tests/core/admin/server/admin-mfa.js`: the state reset, a session minted without a
challenge (the old `createUtils().login()`), runtime config changes and the schema inspector.
