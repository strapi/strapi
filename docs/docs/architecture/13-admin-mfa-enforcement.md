---
title: Admin 2FA enforcement
description: 'How the admin panel requires two-factor authentication: enforcement modes, grace periods, locks, and the security-settings endpoint.'
---

Enrolment on its own is opt-in. Enforcement is the policy that makes it mandatory, runs a grace
period, and locks accounts that let the grace period expire. Read
[Admin two-factor authentication](./12-admin-two-factor.md) first.

## Modes

Policy lives in `core_store` under the admin store key `security-settings`, **not** in
`config/admin.ts`: it is an organisation decision an administrator makes in the UI, not a
deployment setting.

| Mode            | Who must enrol                                     |
| --------------- | -------------------------------------------------- |
| `off` (default) | Nobody. No grace runs, existing locks stay dormant |
| `optional`      | Members of the required roles                      |
| `required`      | Everyone with a local password                     |

`graceDays` (integer 1..30, default 7) is how long a required user has between their first session
and the lock.

The stored document holds `{ mfa: { mode, graceDays }, trustedDevices, passkeys }`. The per-role
requirement is **not** in it: `requiredRoles` is read from and written to the
`admin::mfa-role-requirement` model (one row per required role, with a cascading foreign key to
`admin_roles`), and the endpoint presents both together. A model rather than a list in the
document, because the document travels with a data transfer's configuration stage and role ids do
not match across instances.

`optional` with no role flagged requires nobody, so `GET` reports it as `off` rather than as a
configured state with nothing selected. This is normalised on read only (`getSettings`): the
stored mode is left alone, and enforcement, which reads the stored mode, decides exactly as before.
Installs that stored the former `optional` default therefore read as `off` with no migration.

While the mode is `off`, role flags are kept so a later raise can bring them back, but they require
nobody. The guard and the downgrade gate below treat them that way: turning one back on counts as
adding it, and dropping one relaxes nothing.

Anything unreadable in the stored document falls back to the default with a warning rather than
failing the request, the same rule the config validator uses.

The document is read in one place, `server/src/mfa/settings.ts`, which the `admin::mfa` and
`admin::security-settings` services both use and which uses neither of them.
`readSecurityPolicy` parses the whole document from one read; `getSettings` uses it, and so does
`GET /mfa/me`. The single-part readers (`readMfaEnforcement`, `readTrustedDeviceSettings`,
`readPasskeySettings`) are for the paths that need one part.

**Read and written by exact key.** The admin `core_store` keys two-factor authentication relies
on (`security-settings`, `mfa-feature-state`, and `auth` where enforcement reads the SSO-locked
roles) go through `server/src/mfa/admin-store.ts`, not `strapi.store().get()`. It reads the
candidate rows by key and keeps only the row whose stored key is byte-for-byte the requested one;
no exact match reads as a missing row, so the defaults apply. Under a case- or accent-insensitive
collation (MySQL's default) the database would otherwise also match a row whose key differs in
case, accents, width or trailing spaces, and could return it for the policy. A write updates the
exact row, or creates it beside such rows, which it leaves untouched. Values are encoded as the
core store encodes them, so either path reads what the other wrote.

## Exemptions

EE SSO logins bypass the second factor entirely, by design: the identity provider owns that
account's second factor. The SSO callback (`redirectWithAuth`) calls no `enforce`, and it marks the
session with `authMethod: 'sso'` in its metadata, which every rotation carries over. The refresh
path reads that mark and skips `enforce` for the whole login, so an SSO login is never locked or
put on a grace clock by a later refresh either. The rules below decide who enforcement applies to
among accounts that do sign in with a password.

`isExemptFromMfa` is the single place this is decided, and enforcement, the guard, and the refresh
path all go through it. An account is exempt when:

1. **It has no local password.** An SSO-only administrator has no password to pair a second factor
   with, so there is nothing to enforce.
2. **EE SSO is enabled and one of the user's roles is in `ssoLockedRoles`.** Those users are
   already blocked from local login.

The `ssoLockedRoles` comparison intentionally mirrors EE's own (`ee/server/src/utils/sso-lock.ts`),
including leaving the configured id uncoerced: a numeric entry that EE's strict equality fails to
match must also fail to match here. Making this exemption broader than the local-login block EE
actually enforces would exempt a password-holding user from MFA they should be subject to.

## The grace and lock lifecycle

`enforce(user)` runs on **every path that mints a session** for a password-holding user (login,
register, register-admin, reset-password) and again on the refresh path (`enforce` calls in
`controllers/authentication.ts`). Outcomes:

| Outcome   | When                                                      | Effect                                                                                        |
| --------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `none`    | Feature off, mode `off`, exempt, or holds a usable factor | Session issued normally                                                                       |
| `grace`   | Required, no usable factor, deadline in the future        | Session issued, carrying `mfaEnrolmentRequired: true` and `mfaGraceUntil`                     |
| `refused` | Locked, or the grace deadline has passed                  | `MFA_LOCKED` (403, `PolicyError`), after emitting `admin.auth.error` with reason `mfa_locked` |

On the refresh path a refusal is not an error page: the refresh answers 401 `Invalid refresh
token`, the cookie is cleared, and the user lands on the login screen, where the next attempt
gets the 403. The refresh validates the token, enforces, and only then rotates. So a refused user
never spends the token, and an enforcement error (a 500) leaves the presented token valid for the
retry instead of signing the browser out.

"Holds a usable factor" is `hasUsableFactor`: an active authenticator app, or an active passkey
while passkeys are on and the deployment can run a ceremony (see
[Factors](./12-admin-two-factor.md#factors)). A stored factor that cannot be used does not satisfy
the requirement: an account whose only factor is a passkey, once the organisation turns passkeys
off, stays enrolled (its login still challenges, and a recovery code answers it) and gets a grace
period to set up an authenticator app. Turning passkeys back on satisfies it again.

A required account cannot remove its last factor: `/mfa/disable`, `/mfa/totp/remove` when the app
is the last factor, and the removal of its only passkey answer 403 `MFA_REQUIRED`, decided inside
the removal's transaction so two removals at once cannot get past it (see
[Removing the authenticator app](./12-admin-two-factor.md#removing-the-authenticator-app)).

The first session of a required user with no usable factor stamps `graceUntil` on the user's
`admin::mfa-user-state` row, creating the row if needed. Once that deadline passes, the next
session attempt sets `lockedAt`, **invalidates every session for the account**, records
a `locked` event and emits `admin.mfa.locked`, then refuses. A lock is **not** emailed: the
user learns of it at the login screen, and the audit log carries it.

The account's admin API tokens are refused too (401 `Token owner is locked`) while the lock holds:
`authenticateAdminToken` asks `mfa.isLocked`, which counts a stored lock only where login would
refuse it (enforcement on, account still required, no usable factor) and changes nothing. An
unlock makes them work again. See
[Feature gating](./12-admin-two-factor.md#feature-gating).

Both stamps are written as **conditional single UPDATEs whose affected-row count is the decision**,
never read-then-write. A read-then-write would let a refresh-path lock race an administrator's
unlock and silently win. When a precondition turns out to be gone (an unlock landed in between),
the evaluation re-reads the row exactly once and then decides on what it says.

When a user stops being required (the mode dropped, a role flag cleared), both stamps are cleared
on their next session so a stale lock cannot outlive the policy that created it.

Grace clocks keep running while the mode is `off`. So that resuming enforcement after a pause
longer than `graceDays` does not lock every previously graced user at their next session, a save
that moves the mode from `off` to anything else clears `graceUntil` on every unlocked account,
in the same transaction. Each user gets a fresh window and a banner.

The same applies to any account a change makes **newly required**, because its stamp may be left
from an earlier requirement whose clock kept running:

- A settings save (`restartStaleGrace` in `services/security-settings.ts`) clears the stamp of every
  unlocked account it newly requires: everyone when raising `optional` to `required` who held no
  enforced role, and under `optional` the holders of an added role who held no enforced role
  before. Accounts already required keep their running deadline.
- A role change on a user (the `admin::user` `beforeUpdate` lifecycle in `mfa/model-hooks.ts`) calls
  `clearGraceIfStale` with the row as it was. If the account was not required before the change, its stamp is stale and is cleared.
- The future flag and `admin.auth.mfa.enabled` need a restart to change. `syncFeatureState` runs at
  every boot and keeps `mfa-feature-state` in the admin `core_store`. The first boot with the
  feature on after a boot with it off (or with no marker yet) clears every unlocked grace stamp.

Locks are never cleared by any of these. Only an unlock does that.

Sessions are invalidated through `strapi.sessionManager('admin')`. If the admin origin is not
registered, the lock and its event still land and a warning is logged, rather than the lock
silently failing.

## Acting on another user's factor

Unlocking, resetting and removing another user's passkeys each lower that user's protection, so
all three routes share one gate (`authorizeActionOnUser` in `controllers/mfa.ts`), applied after
the target is found and before anything is spent:

- **Only a super admin may do it to a super admin**, or `admin::users.update` alone would let a
  lesser administrator strip a super admin's factor and hand that account a fresh, password-only
  grace window. Otherwise 403 with code `MFA_SUPER_ADMIN_TARGET`, before any token is spent.
- **The acting administrator spends a step-up** naming the target (`mfa.users.unlock`,
  `mfa.users.reset` or `mfa.users.passkeys.remove`, with `subjectId` the user), in the
  `X-Strapi-Reauth` header. They obtain it from `POST /admin/mfa/reauth` with a second factor when
  they have one, else their password, else (SSO only) a login under five minutes old. See
  [Step-up re-authentication](./12-admin-two-factor.md#step-up-re-authentication). A missing token
  is 400 `MFA_REAUTH_REQUIRED`; a token for another action or user is 403 `MFA_REAUTH_INVALID`.

The routes take no body. The rate limiter sits on `/mfa/reauth`, which checks the secrets. In the
panel, `TwoFactorPanel` and `UserLockStatus` step the acting administrator up through
`ConfirmDowngradeDialog`, which passes the action and the user's id to `StepUpDialog`. The CLI commands need none of this: whoever runs them already has the
server.

## Unlocking

```
POST /admin/mfa/users/:id/unlock     # requires admin::users.update, step-up mfa.users.unlock
```

204 on success, 404 for an unknown user, 400 when the account is not locked. It clears both the
lock and the grace stamp; no new grace is written, so the user's next session starts a fresh
window.

From the CLI, for when nobody can get in:

```bash
strapi admin:unlock-user-mfa -e user@example.com
```

An unlock does not touch the second factor, and a reset does not lift a lock. The two are
deliberately separate operations.

## Resetting another user's factor

```
POST /admin/mfa/users/:id/reset      # requires admin::users.update, step-up mfa.users.reset
```

Strips the account's second factor entirely (authenticator, recovery codes, passkeys and
trusted devices) and invalidates every session for it. 204 on success, 404 for an unknown user,
and 204 (not 400) for an account that was never enrolled: the caller's intent is "this account
must end up with no second factor", which an unenrolled account already satisfies.

This is the way back for a user who still knows their password but has lost their authenticator
and spent their recovery codes. There is no lock to clear in that situation, so unlocking does
not help. The reset is one transaction: the sessions are evicted first, then the factors removed
and the audit event written. A failing eviction or event write leaves the factor in place, so a
reset done because the account was suspected compromised never removes the factor while an
attacker's session stays alive.

`admin:reset-user-mfa` on the CLI calls the same service method, for when nobody can sign in at
all.

The route refuses the caller's own id with 400. Resetting yourself goes through
`/mfa/disable`, which takes a step-up with your second factor.

## The security-settings endpoint

```
GET  /admin/security-settings              # admin::security-settings.read
PUT  /admin/security-settings              # admin::security-settings.update
GET  /admin/security-settings/mfa-impact        # admin::security-settings.read
GET  /admin/security-settings/passkeys-impact   # admin::security-settings.read
```

Every route also carries `admin::isMfaEnabled` and `admin::isSessionAuthenticated`, so an admin API
token is refused with 403 (see [Feature gating](./12-admin-two-factor.md#feature-gating)).

Both actions are defined in `server/src/config/admin-actions.ts` under the `security` category.
The admin bootstrap leaves them out, and the feature's own bootstrap (`server/src/mfa/index.ts`)
registers them only while the future flag is on and the kill switch leaves the feature on, so they
never appear in the RBAC matrix for a page that does not exist. A role's grants of them are kept
while they are unregistered.

`PUT` keeps `admin::rateLimit`, keyed on the account, and every save records
`admin.security-settings.update` in the EE audit log with the changed fields.

`mfa-impact?mode=&requiredRoles[]=` answers `{ affected, enrolled }` for a proposed policy:
how many accounts it would newly require, and how many of those already hold a usable factor
(`usableFactorUserIds`, one query for every user). Accounts the
stored settings already require are not counted, so requiring a role with no users while another
role is required reports zero rather than that other role's users. The UI calls it
before any save that raises enforcement and shows the count in a confirmation dialog, so a
`required` save that starts a grace clock for 300 people is never a single click.

`PUT` semantics: **per object, no merge inside an object.** Each of `mfa`, `trustedDevices` and
`passkeys` present in the body replaces its object whole; an absent one is left untouched; a body
with none of the three is rejected. The stored document is always rewritten whole, inside the
transaction, from a fresh read, so an absent object is re-written as it stands now rather than as
it stood when the request began. A role id in `requiredRoles` that does not exist is refused
(`UNKNOWN_ROLE`).

### The self-lockout guard

The one write that sets policy may not require a second factor of a caller who does not have one.
A caller who is neither exempt nor enrolled is refused when the save either raises the mode to
`required` or, with the resulting mode `optional`, adds a role they themselves hold to
`requiredRoles` (a flag kept under `off` counts as added). Without this, an administrator
could lock themselves out with a single save. The refusal carries code `ENROL_FIRST`, and the UI
shows a link to the profile page before the save is attempted.

### No raise without an encryption key

TOTP secrets are stored encrypted, so without `admin.secrets.encryptionKey` (usually
`ENCRYPTION_KEY`) nobody can enrol. Requiring a factor then only starts every affected user's
clock towards a lock. So any save that puts someone newly on the clock (a raise to `required`, or
an added role under `optional`) is refused with code `NO_ENCRYPTION_KEY` while
`canEncryptSecrets()` is false. Lowering enforcement still works. Bootstrap also logs an error when
the feature is on and the key is missing.

### Downgrades need a step-up

Session authority alone is not enough when the session may be the thing that was taken, so any
save that **relaxes** protection spends a step-up token for `security-settings.downgrade`, sent in
the `X-Strapi-Reauth` header (400 `MFA_REAUTH_REQUIRED` when missing). The relaxing changes are:

- A lower `mode`
- A role removed from `requiredRoles`, **while the resulting mode is not `required`** and the
  previous mode was not `off`. Once mode alone covers every local-password user the per-role list
  is inert, so removing a role on the same save that raises to `required` is not a downgrade, and
  under `off` the flags required nobody to begin with
- A longer `graceDays`
- Enabling trusted devices, or a longer trust `days` while enabled
- Disabling passkeys. The passkeys are kept and stop being accepted, but it turns off the factor
  that cannot be phished

Raising protection needs nothing extra, and a save refused for a reason of its own (the
self-lockout guard, an unknown role, no encryption key) is refused before the token is spent.

The token is spent before the transaction opens, and the relaxing terms are computed again inside
it against the fresh read. If a concurrent save turned a save that spent no token into a
relaxation, it is refused with `SETTINGS_CONFLICT` rather than applied, and the caller retries with
a token. The transaction first takes `SELECT ... FOR UPDATE` on the Super Admin role row, so on
PostgreSQL and MySQL two saves cannot both make that fresh read before either commits. The settings
document itself may not exist yet, which is why a role row that always exists is locked. SQLite
ignores the clause and has a single writer.

No caller is exempt. A **password-less** (SSO-only) administrator steps up with a recent login like
any other step-up, so an SSO-only organisation can relax its settings without the old dead ends:
there is no refusal for lowering enforcement and no session-authority pass for turning passkeys
off.

The server and the admin panel import the same downgrade rules from
`packages/core/admin/shared/utils/security-downgrade.ts`, so the UI never asks for a step-up the
server would not have asked for. The panel has no exemption of its own: every downgrade opens the
step-up dialog, and `useSecuritySettingsSave` sends the `security-settings.downgrade` token with the
save.

## What the UI shows

- **Settings > Security** (`pages/Settings/pages/Security/SecurityPage.tsx`): one card per policy
  object and one Save in the page header. The page owns one draft of all three objects, and
  `useSecuritySettingsSave` sends only the changed ones in a single `PUT`. A raise shows its impact
  dialog first; any downgrade in the save (one or several kinds) then opens one
  `ConfirmDowngradeDialog`. When the save combines several kinds, the dialog names each change on
  its own line: the roles no longer required (by name), "no longer required for everyone", the new
  grace or trust period against the old one, and the number of passkeys that stop being accepted
  (they are kept), with the number of users left with only their recovery codes. Leaving the page
  with unsaved changes asks for confirmation
- **Settings > Users**, list: with the flag on, the User status column reads Inactive (`neutral`),
  Locked (`danger`) or Active (`success`), in that order of precedence: an inactive account cannot
  log in at all, and a lock only stops password login. With the flag off it is the develop badge
  (Active, or Inactive in `danger`). A two-factor column, shown to holders of
  `admin::users.update` while the flag is on, reads only Enabled or Not set up, with the factors of
  an enrolled account ("Authenticator app and 2 passkeys", "1 passkey") and the requirement each as
  a small line under it: "Required from next login" (required, grace not started), "Required,
  {n} days left", or "Required" once locked. No line when it is not required
  (`utils/mfaRequirement.ts` derives it for the list and the user page)
- **Settings > Users**, per user: the lock and its Unlock action sit with the account status in
  Details (`components/UserLockStatus.tsx`). A viewer without `admin::users.update` sees the lock
  read-only, without Unlock; `TwoFactorPanel.tsx` shows only the two-factor state
  (Enabled with the factors, or Not set up with the same requirement line and the deadline), the
  reset action, and trusted-device and passkey counts. Removing the passkeys of a user with no
  authenticator app warns that it turns two-factor authentication off for them, and the server
  then ends it as a reset does. An unlocked account has no lock and no grace, like one that
  never started, so right after an unlock made on that page the panel reads "Required from next
  login" even when the viewer cannot read the security settings
- **Settings > Roles** is read-only for two-factor authentication: the requirement is set only in
  Settings > Security. `hooks/useRoleTwoFactorRequirement.ts` reads `GET /admin/security-settings`
  (holders of `admin::security-settings.read`, flag on) and tells whether a role is covered:
  everyone ("required"), or the role is in `mfa.requiredRoles`. A role in `mfaExemptRoles` (the
  SSO-locked roles the server exempts, from `exemptRoleIds` in `services/mfa-requirement.ts`, matched as
  `isExemptGiven` does) is never covered, so these pages agree with the users list. On Edit a role,
  a covered role shows an `Alert` under the header ("Users with this role must set up two-factor
  authentication. Change this in Settings › Security.") with a link to the Security page. The Roles
  list has a "Two-factor" column that reads "Required" or stays empty
- Every two-factor date with a time (deadlines, locks, device use, events) names its time zone
  (`admin/src/utils/mfaDates.ts`), since the viewer and the user are often in different ones
- **A grace banner** (`components/MfaGraceBanner.tsx`) for a user inside their grace period. It links
  to the profile page, except on the profile page itself

`GET /admin/users` and `GET /admin/users/:id` append `mfaEnabledAt`, `mfaGraceUntil`,
`mfaLockedAt` and `mfaRequired` for a caller holding `admin::users.update` (`withMfaState` in
`controllers/user.ts`), so the list shows state without a call per row. The first three are
computed by `summariseUsers` in `services/mfa-factors.ts` from the factors and the user state, with two
queries for the page and none while the feature is off. Other readers get
`mfaLockedAt` alone, because the lock is a login state shown in the user status, and the
two-factor column and panel stay hidden from them. `mfaRequired` comes from
`requiredForUsers` in `services/mfa-requirement.ts`, the same rules as `isMfaRequiredFor` with exemptions
applied, reading the settings and the SSO-locked roles once per page.

## Key files

- Service: `packages/core/admin/server/src/services/security-settings.ts` (policy write, the
  guard, the downgrade gate), `services/mfa-requirement.ts` (`isExemptFromMfa`,
  `isMfaRequiredFor`, `requiredForUsers`, `enforcementImpact`) and `services/mfa-enforcement.ts`
  (`enforce`, `unlock`, `isLocked`, `syncFeatureState`), composed by the `admin::mfa` facade
  (`services/mfa.ts`)
- Policy reader: `packages/core/admin/server/src/mfa/settings.ts`, over the exact-key
  `core_store` access in `mfa/admin-store.ts`
- Error codes: `packages/core/admin/shared/utils/mfa-error-codes.ts`
- Routes: `packages/core/admin/server/src/routes/security-settings.ts`
- Actions: `packages/core/admin/server/src/config/admin-actions.ts`
- Contracts: `packages/core/admin/shared/contracts/security-settings.ts`
- Tests: `tests-next/api/tests/core/admin/admin-mfa-enforcement.api-test.ts`,
  `tests-next/ui/tests/admin/mfa-enforcement.ui-test.ts`
