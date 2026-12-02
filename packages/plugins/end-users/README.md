# Strapi End Users

This plugin adds authentication for the end users of your application (sign-up, sign-in, sessions, roles and
permissions), built on [Better Auth](https://www.better-auth.com).

## Route policies

Four policies gate a project's own REST routes on the signed-in end user:

| Policy                               | Config                                       | Refuses with              |
| ------------------------------------ | -------------------------------------------- | ------------------------- |
| `plugin::end-users.is-authenticated` | none                                         | `AUTHENTICATION_REQUIRED` |
| `plugin::end-users.has-role`         | `{ roles: string[], mode?: 'any' \| 'all' }` | `ROLE_REQUIRED`           |
| `plugin::end-users.is-verified`      | none                                         | `EMAIL_NOT_VERIFIED`      |
| `plugin::end-users.has-two-factor`   | none                                         | `TWO_FACTOR_REQUIRED`     |

```ts
// src/api/report/routes/custom-report.ts
export default {
  routes: [
    {
      method: 'GET',
      path: '/reports/summary',
      handler: 'report.summary',
      config: {
        policies: [
          'plugin::end-users.is-verified',
          { name: 'plugin::end-users.has-role', config: { roles: ['Editors', 'Reviewers'] } },
        ],
      },
    },
  ],
};
```

`has-role` names roles by name or `documentId`; `mode: 'any'` (the default) needs one of them, `mode: 'all'` every
one. A `has-role` with no roles stops the start. A refusal is a 403 whose `error.name` is `PolicyError` and whose
`error.details.code` is the code above. A caller who reaches a policy without being signed in, an API token included,
is refused with `AUTHENTICATION_REQUIRED` by all four. The route still needs its action granted to the roles that call
it, and it must not set `auth: false`, since then nobody is signed in. Strapi checks that grant before any policy runs,
so a request with no token on a route the Public role is not granted answers a 403 `ForbiddenError`, not
`AUTHENTICATION_REQUIRED`. A client should read a 403 with no token sent as "signed out". GraphQL does not run route policies, so a rule that must hold
on both APIs belongs in a condition.

## Custom controllers and routes

The core controllers of a collection type run the checks that make a role's conditions hold: before an update or
delete they call `strapi.contentAPI.permissions.assertEntry`, which answers 404 for an entry the caller's conditions
(an `is-owner` condition, for one) do not match; on a create or update they judge the data written with `assertWritten`,
and without the `publish` action they write a draft. These checks live in the controllers, not in the Document Service,
so a controller of your own that calls `strapi.documents()` or a service directly skips all of them. A custom route
gets its route-level permission and nothing more.

A custom controller that writes on behalf of an end user must call them itself:

```ts
// src/api/note/controllers/note.ts
import { factories } from '@strapi/strapi';

export default factories.createCoreController('api::note.note', ({ strapi }) => ({
  async archive(ctx) {
    const { id } = ctx.params;
    const { auth } = ctx.state;

    await this.validateQuery(ctx);
    const query = await this.sanitizeQuery(ctx);

    // 404 when the caller's conditions do not match the entry, as for a missing one
    await strapi.contentAPI.permissions.assertEntry(auth, 'update', 'api::note.note', id);

    const entity = await strapi.documents('api::note.note').update({
      ...query,
      documentId: id,
      data: { archived: true },
    });

    return this.transformResponse(await this.sanitizeOutput(entity, ctx));
  },
}));
```

Reads need `validateQuery` and `sanitizeQuery`, as they do without this plugin. A write that sets data from the
request also needs `validateInput` and `sanitizeInput`, and, for a type with draft & publish, `resolveWriteStatus`
before the write and `assertWritten` inside the transaction that wrote (see the core controllers for the order).

In development the plugin logs one warning per route when an end user's write on an action whose permission has a
condition succeeds and none of these checks ran in that request, so a controller that skipped them shows up in the
log. Nothing is logged in production, and API tokens are not affected.

## Sessions

A session lasts `session.expiresIn` (7 days by default) from the last time it was extended. A request made once
`session.updateAge` (1 day by default) has passed since then extends it by `expiresIn` again, so a session used at
least once every 7 days never expires. Both are set in `config/plugins.ts`, as a number of seconds or a number and a
unit (`s`, `m`, `h`, `d`, `w`), and the Sign-in settings show them read-only:

```ts
// config/plugins.ts
export default () => ({
  'end-users': {
    config: {
      session: { expiresIn: '30d', updateAge: '12h' },
    },
  },
});
```

`session.cookieCache` (off by default, or a duration such as `'5m'`) lets Better Auth's `/get-session` answer from a
signed cookie for that long without reading the database, so a revoked session or a banned user still looks signed in
to it until the cache runs out. Strapi's own authorization always reads the database.

A session ends when it expires, when the user signs out or signs it out from another device, when an administrator
signs the user out, when the user is banned, and, for every session but the one that made the change, when the user
changes their password or email address. A client cannot tell these apart: every one answers the same 401.

## What a client gets back

| Request                                                                          | Answer                                                                                                                            |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Content API, a token that names no live session                                  | 401, `error.name` `UnauthorizedError`, message `Invalid credentials`, no code                                                     |
| Content API, no token                                                            | 403 `ForbiddenError` when the Public role is not granted the action (see Route policies)                                          |
| Content API, the user's role requires two-factor and the session did not pass it | 403 `PolicyError`, `error.details.code` `TWO_FACTOR_REQUIRED`                                                                     |
| Content API, a banned user                                                       | 403 `PolicyError`, `error.details.code` `USER_BANNED`                                                                             |
| Content API, email verification required and not done                            | 403 `PolicyError`, `error.details.code` `EMAIL_NOT_VERIFIED`                                                                      |
| Content API, the cookie sent from an origin not trusted                          | 403 `PolicyError`, `error.details.code` `ORIGIN_NOT_TRUSTED`                                                                      |
| `GET /api/auth/get-session`, signed out or the session ended                     | 200 with the body `null`, not a 401                                                                                               |
| `/api/auth/*`, too many requests                                                 | 429 with Better Auth's body `{ "message": "Too many requests. Please try again later." }` and an `X-Retry-After` header (seconds) |
| Users & Permissions compatibility routes, too many requests                      | 429 with Strapi's envelope, `error.name` `RateLimitError`                                                                         |
| `/api/auth/*`, any other refusal                                                 | Better Auth's own status and `{ "code", "message" }` body                                                                         |

The Content API has no rate limit of its own.

**Native apps.** A native app signs in through `/api/auth` and sends the value of the `set-auth-token` response header
as `Authorization: Bearer` (see "Only the signed session token works as a Bearer token" below). A `redirectTo` or
`callbackURL` with a custom scheme, such as `myapp://reset`, is refused with a 403 `INVALID_REDIRECT_URL` until the
scheme is in `trustedOrigins`: `'myapp://'` allows every address of that scheme, and `'myapp://reset'` only that path
and below it. Another app on the device can register the same scheme and receive the link, so for emailed links prefer
an `https` address the app opens as an Android App Link or an iOS Universal Link.

**Tests.** The rate limits are on in every environment, so an integration suite that signs up and signs in several
users from one address is answered 429 within a few tests. Turn them off for the test run:

```ts
// config/plugins.ts
export default ({ env }) => ({
  'end-users': {
    config: {
      rateLimit: { enabled: env.bool('END_USERS_RATE_LIMIT', true) },
    },
  },
});
```

Better Auth is published as ES modules only. Jest without an ESM transform cannot load it, and Strapi then reports an
`Unknown error` from loading the configuration with no file or message. Compile `better-auth`, `@better-auth/*` and
their ES module dependencies with a transform in Jest (`transformIgnorePatterns` and a transform for `.mjs`), or use
Vitest.

## Things to know before you deploy

**A frontend on another origin needs to be a trusted origin.** A browser app that reads or writes with the session
cookie from an origin other than the server's must be listed in `trustedOrigins` in the plugin's config in
`config/plugins.ts` (Better Auth also reads `BETTER_AUTH_TRUSTED_ORIGINS`). Otherwise a request that carries the cookie
and sends an `Origin` the plugin does not trust is refused on the Content API with a 403 whose `error.details.code` is
`ORIGIN_NOT_TRUSTED`, and a read of `/api/auth` from that origin arrives without the cookie, so the user looks signed
out. A request with no `Origin` header, and one that sends a Bearer token, is not affected.

**Roles with conditions link entries by `documentId` only.** For a caller whose roles carry conditions, a relation in
a write must name the entries it links to by `documentId`; a numeric `id` is refused with a 400. Such a caller also
cannot connect or set a morph relation (it can still disconnect one), because the entries it would link cannot be
checked against the role's conditions.

**A secret is required everywhere but development.** Outside `development`, `NODE_ENV=test` included, the plugin
refuses to start without a real `END_USERS_SECRET` (or `secret` in its config); a short one, and a published
placeholder such as the one in an `.env.example`, do not count. In development it generates one and stores it in
`.env`.

**After an upgrade, users of a role that requires two-factor sign in once more.** Sessions that were open before the
upgrade carry no record of a second factor, so a user whose role requires two-factor is asked to sign in again, and
this time to complete the second factor. For such a role, a session made by a provider, a magic link or an email code
is refused, because none of them proves a second factor; a trusted device and a passkey count.

**Behind a reverse proxy, set `server.proxy` and `maxIpsCount`.** The rate limits count requests per client address.
With `proxy: { koa: true }` and no `maxIpsCount` in `config/server.ts`, the address comes from the first entry of
`X-Forwarded-For`, which the client writes, so anyone can pick the address the limits see and never reach one. Set
`maxIpsCount` to the number of proxies in front of Strapi. Without `proxy`, every request has the proxy's address and
the limits are shared by all clients. The plugin warns at start when the first of these is the case.

**A change to a role's permissions reaches other instances within 30 seconds.** Each instance keeps what it has read
of the permissions for 30 seconds, so a project that runs several instances sees a change on the one that took it at
once, and on the others after the cache expires.

**Sign-up and username availability show which accounts exist, unless email verification is required.** A sign-up with
an address that is taken, and a check that a username is available, answer differently from a free one. Turn on
"Require email verification" in the Sign-in settings if you do not want anyone to be able to find out whether an
address or a username has an account.

**Adding `anonymous()` gives the default role to anyone who asks.** The anonymous sign-in endpoint makes a user and a
session without any credential, and the user gets the default role. Add the plugin only if that is what you want, and
keep the default role to what a visitor may do.

**A cookie domain shared across subdomains lets any of them set the session cookie.** With `cookies.domain` set, the
session cookie is sent to every subdomain of that domain, and any application served from one of them can set it for
the others. Use it only when every subdomain is yours and trusted.

**Upload routes are not narrowed by role conditions.** A role's conditions apply to the entries of a content type. The
upload routes (`plugin::upload`) are granted whole or not at all, so a role that may upload may reach every file its
route permission covers, whatever conditions its other rows have.

**Two administrator permissions are account-takeover grade, and are separate from the rest.** The role editor lists
them under Plugins, and a Super Admin has them by default. Give each only to administrators you would trust with any
end user's account.

- _Manage the Security panel of end users_ (`security.manage`) is needed, besides the Content Manager's update
  permission on end users, to reset a user's two-factor, unlink a sign-in method, send a password reset or a
  verification email, sign a user out and ban or unban. The Content Manager's update permission alone is a routine
  editor's, so it only lets an administrator look at the panel. The same permission is needed to write the fields
  those actions change through the Content Manager's own create, edit and publish: `email`, `emailVerified`,
  `twoFactorEnabled`, `banned`, `banReason`, `banExpires`, `lockedUntil` and `failedSignIns`, and any other field the
  engine owns (what a Better Auth plugin adds, such as `phoneNumberVerified`). Without it such a write is refused with a
  403 that names the fields. Saving a user with those fields unchanged, as the edit page does, still works, and so does
  entering the address of a new user.
- _Manage custom providers and account linking_ (`providers.custom`) is needed to add or edit a custom OpenID Connect
  provider, to change "Trust for account linking", and to set or change a field a built-in provider's address is built
  from (a domain, a tenant, an issuer), which includes the first setup of such a provider. A provider an administrator points at an identity provider of
  their own, or marks as trusted, lets an account at that provider attach to an existing user with the same email
  address. Updating a provider's client id, secret or enabled switch needs only the permission to update providers.
  That permission still lets the server request an address the administrator enters: the discovery URL of an OpenID
  provider is fetched when the provider is saved and when it is rebuilt, from your network.

When an administrator changes a user's email address in the Content Manager, the user is signed out everywhere and the
plugin emits `end-users.user.email-change` with the administrator's id and the user's `documentId`, as it does for the
Security panel's changes.

**The account lockout can be used to lock someone out.** After repeated wrong passwords an account is locked for the
lockout duration, whoever sent them, so anyone who knows an address can keep that account locked by repeating the
attempts. The owner gets back in when the lock ends, or by resetting the password; an administrator can unlock the
account from the Security panel.

**For a user with only emailed codes, the mailbox is the second factor.** If a user has no authenticator app and no
passkey, the code sent by email is their second step, so whoever can read their mail can complete it. A role that
requires two-factor is only as strong as the mailboxes of its users.

**A passkey counts as a second factor only with user verification.** A passkey used without the authenticator checking
the person (a PIN, a fingerprint) proves only that the device was present, so it does not satisfy a role that requires
two-factor.

**Changing an email address takes two confirmations.** `/change-email` first mails the current address, which has
to approve the change, and then the new one, which has to prove it is the user's. A user whose current address was
never verified is refused (`CURRENT_EMAIL_NOT_VERIFIED`) and verifies it first, and a user with two-factor needs a
session that passed it. An administrator can let unverified users through with `account.allowUnverifiedEmailChange`
(Settings, End users, Sign-in, Account; off by default): the new address then confirms, and nobody approves from the
old one, so whoever holds the session of an unverified user can move the account to another address. It applies on
the next request, and the two-factor rule stays. When the change completes, the user's other sessions are signed out.

**Only the signed session token works as a Bearer token.** Send the value of the `set-auth-token` response header, or
the `jwt` the compatibility routes answer with, in `Authorization: Bearer`. The `token` field in Better Auth's JSON
answers is the stored form and is refused, so a copy of the database is not a set of working sessions. A client that
kept that stored form from before this version signs in again.

**Tokens from identity providers are encrypted at rest.** The access and refresh tokens a provider returns are stored
encrypted with the plugin's secret, and are not readable from a copy of the database alone. The ID token is stored as
the provider sent it. Changing the secret makes the stored tokens unreadable, and users sign in with the provider again.

**A data transfer copies sessions and secrets on purpose.** `strapi transfer`, export and import move the plugin's
tables whole, sessions, accounts and stored provider secrets included, because a transfer syncs one environment to
another exactly. Transfer only between environments you would trust with each other's users.

## Moving a project from Users & Permissions

The move works the same on Strapi Cloud and on a self-hosted project. No step needs a command. What you change reaches
production through your repository and a deploy, and what you need to read is shown in the admin panel.

1. Back up the production database. The migration copies and rewrites user data, and once the old tables are cleaned up
   a backup is the only way back.

2. Add `@strapi/plugin-end-users` to the project and set the migration to check only, in `config/plugins.ts`:

   ```ts
   export default ({ env }) => ({
     'end-users': {
       enabled: true,
       config: {
         migration: {
           fromUsersPermissions: 'check',
         },
       },
     },
   });
   ```

   Leave `users-permissions` as it is and deploy. In check mode the plugin stays dormant. It creates no table, answers
   no Content API route and writes nothing but its report, so Users & Permissions keeps serving your users. The start
   is refused if Users & Permissions is not loaded, because Strapi would drop its tables.

3. In the admin panel, open Settings, then End users, then Advanced, and read the Migration section on the environment
   that holds the data. It shows the counts of users, roles and permissions, and a list of items. An item marked
   Action needs a decision from you; Info only tells you what will happen.
   Typical items are users whose email or username is the same apart from letter case, providers that need a secret
   entered, and edited email templates that use expressions which cannot be carried over. Fix what the list asks for,
   deploy if the fix is in code or config, and select Check again until nothing is left that you did not expect. You
   can download the report as a file. It holds ids and counts, never an email address, name or secret.

   Two keys change how the migration treats your data, and both are read from `config/plugins.ts` only:

   ```ts
   migration: {
     fromUsersPermissions: 'check',
     // 'keep-oldest' (the default) keeps the oldest user of each duplicate group and rewrites
     // the others; 'abort' stops the migration instead
     duplicates: 'keep-oldest',
     // The sign-up fields to keep. Leave it out to decide from the profile
     registrationFields: ['firstName', 'lastName'],
   },
   ```

4. In development, open the Project files part of the same section. It shows the change to each schema file and to
   `config/plugins.ts`. For the schema files it shows the old and the new text side by side. For `config/plugins.ts` it
   shows the end-users block that will be set, not the whole file, so read your own file next to it. Select Write the
   files to apply the changes. The files are
   written only by a development server that reloads (`NODE_ENV` set to `development` and `autoReload` on), and only
   inside `src/` and `config/`; the write is all or nothing. On any other server, or if the config file cannot be edited
   automatically, the same page gives you the config block and the line that turns Users & Permissions off, to copy by
   hand. Either way, the development database migrates when the server restarts with the new config.

   The plan makes three changes.

   - Attributes you added to the Users & Permissions user move to the end-users profile. The schema file of the old user
     type is deleted. Users & Permissions' own attributes stay behind.
   - Your end-users entry in `config/plugins.ts` gets `compat.usersPermissions: true`, the legacy token settings and
     `END_USERS_SECRET`, and Users & Permissions is turned off. An entry you already have is merged into, not replaced.
     Every key you set in it stays, including the `duplicates` and `registrationFields` choices from step 3.
   - Code that names the old plugin is listed, and not changed.

5. Review the diff and the code findings, then change the code by hand. Each finding names a file and a line:

   | Finding                                                           | What to use instead                                                                                     |
   | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
   | `plugin::users-permissions.user` named in code                    | `plugin::end-users.user` for account fields, `plugin::end-users.profile` for your own fields            |
   | A lifecycle subscription on the old user                          | Subscribe to `plugin::end-users.user` (account fields) or `plugin::end-users.profile` (your own fields) |
   | `strapi.plugin('users-permissions')` services                     | The services of the end-users plugin                                                                    |
   | A custom login provider registered with `providers-registry`      | Register it as an end-users provider                                                                    |
   | A `strapi-server` extension of `users-permissions`                | Move what it does to the end-users plugin or to your own routes                                         |
   | A relation to `plugin::users-permissions.role`                    | End-users has its own roles; the relation needs a decision                                              |
   | A relation that was the inverse side of one owned by another type | The inverse is not moved; the owning side now targets the end-users user without an inverse             |
   | An attribute on both the old user and the profile                 | The profile's is kept and the user's is not moved                                                       |
   | A `config/env/<name>/plugins` file                                | Not changed; apply the same edits by hand                                                               |

   The config findings point at settings that are not carried over, with a note on what replaces each one. For example,
   `validationRules.validatePassword` becomes the password rules under Settings, and `callback.validate` becomes
   `compat.connect.callbacks`.

6. Set `END_USERS_SECRET` where the project runs, to a long random string (the plugin warns below 32 characters). It signs the new
   sessions. On Strapi Cloud that is an environment variable of the project. Set `JWT_SECRET` to the secret Users &
   Permissions signs its tokens with, so tokens issued before the move keep working. In development the plugin generates
   a secret and stores it in `.env` when none is set. Any other `NODE_ENV` (production, staging, test) refuses to start
   without one, or with a published placeholder such as the one in an `.env.example`.

7. Commit the files and deploy with one instance running, as Strapi's own migrations need. The migration runs while
   the application starts, before the database schema is synchronized. If a second instance starts during that time, it
   waits for the first to finish. If a start stops partway, for example because the process was killed, the next start
   picks up where it stopped, after waiting up to 15 minutes for the stopped start's hold on the migration to expire.

   A project with 100,008 users migrated in about 87 seconds on SQLite and in about 166 seconds on Postgres 17, both
   on the same 16-core workstation, start to finish. The rollback on SQLite took about 2 seconds. Time it on a copy of
   your own data before you plan a window, because the figures depend on the database server and its disk. For a
   database with a measured rate, the Migration section also shows an estimate. Read it as a lower bound: the rates
   come from a fast workstation.

   After the migration, the end-users part of your `config/plugins.ts` reads like this. Your file also holds the keys
   you set yourself, and the Users & Permissions entry is switched off.

   ```ts
   export default ({ env }) => ({
     'users-permissions': { enabled: false },
     'end-users': {
       enabled: true,
       config: {
         secret: env('END_USERS_SECRET'),
         migration: {
           fromUsersPermissions: true,
         },
         compat: {
           usersPermissions: true,
           legacyJwt: {
             secret: env('JWT_SECRET'),
             until: null,
           },
         },
       },
     },
   });
   ```

   A start is refused, with a message that says why, when `fromUsersPermissions` is `true` and the end-users tables
   already hold users, and when the old tables exist and the key is not set. If a start stops partway, deploy again: the
   migration resumes from the step it reached.

   If the migration fails the same way on every start, undo it by setting `migration.rollback: true` in
   `config/plugins.ts` and deploying. A rollback that was interrupted is finished with the same key; until then the
   start says so and refuses. After a rollback the project can start in check mode again, by setting
   `fromUsersPermissions` back to `'check'` and turning `migration.rollback` off.

8. Watch the Advanced page. The Migration section now shows the status of the migration and the items to resolve. Mark
   an item resolved once you have dealt with it; providers, templates and rewritten addresses resolve themselves when
   you do what they ask. While compat is on, a Legacy token use block counts the requests that still arrive with a
   token Users & Permissions issued, and when the last one came.

   While compat is on, new passwords are hashed with bcrypt at 10 rounds, the settings Users & Permissions used, so a
   rollback still accepts them. With compat off, new passwords use Better Auth's own hashing; the bcrypt hashes you
   migrated keep working.

9. Set `compat.legacyJwt.until` from those counts: a date (`'2027-01-31'` lasts to the end of that day, in UTC) after
   which old tokens are no longer accepted. Move your front ends to the native endpoints while it runs. When the counts
   show no legacy token use, set `compat.usersPermissions` to `false` and deploy. The first start with compat off
   cleans up. It drops the staging tables the migration carried over, the columns Users & Permissions kept on the user
   and the custom columns the migration copied into profiles. A column it did not copy stays, and the report lists it
   as an item for you to resolve. After the cleanup, the way back is a backup.

   With compat on, the old routes (`/api/auth/local`, `/api/auth/local/register` and the rest) keep answering as
   Users & Permissions did, and a provider keeps its `/api/connect/<id>/callback` address, so nothing changes at the
   identity provider.

### Rolling back

Before compat is turned off and the cleanup has run, the migration can be undone.

1. Set `migration.rollback: true` and deploy. The rollback runs while the application starts, in one transaction, and then
   stops the start with the steps that follow. A restart that finds `rollback` still set after a rollback is refused
   in the same way, so a process manager cannot bring the project up on empty tables.
2. Revert the commit that switched the project to end-users, so Users & Permissions is loaded again.
3. Remove `migration.rollback` and deploy.

Everything the migration moved comes back from its current state, including users created after the move and the
spelling of each username. Some things cannot come back, and the log counts them. Profile attributes added after the move
and provider accounts beyond a user's first stay behind, and so do roles beyond a user's first, since Users & Permissions
gives a user one role. Changes to role permissions made after the move are lost too, because the permissions staged
before it come back. Settings, provider and email template edits made after the move are not carried back either, and
Users & Permissions goes on with the ones it had. When a profile permission of an admin role cannot be merged into the
matching user permission without granting more than the user permission did, it is dropped and the log names the fields
to grant again in the admin. A rollback is refused once compat is off or the cleanup has run, unless an earlier rollback was interrupted, which it
finishes. Otherwise restore the backup instead.

To migrate again after a rollback, switch the project to end-users again with `migration.fromUsersPermissions` set to `true`; the old tables are still in place.

### What is not carried over

- Pending password reset tokens. Those users ask for a new reset. Pending confirmation links keep working while compat
  is on.
- The Content Manager layout of the user type (list columns and the edit view). Set it up again in the admin panel.
- The per-email rate limit of Users & Permissions. Sign-in is protected by the account lockout and a per-address limit;
  forgot-password and register have no per-email limit.
- Providers registered through `providers-registry`. They are listed as items, and you register them as end-users
  providers.
- Signing in through a provider to an existing account with the same address when the provider does not say the address
  is verified (Facebook, VK, LINE and Spotify never do). That sign-in is refused until an administrator turns on Trust
  for account linking for the provider (Settings, End users, Providers). Users who signed up with Facebook under Users &
  Permissions, had confirmed their address and were not blocked are the exception, and Facebook is the only provider that
  is. It does not say whether an address is verified, but according to a third-party integration article and Meta's
  documentation, Facebook returns no address that it has not confirmed. The plugin relies on that. While compatibility
  mode is on, the migration records a pending link for each of these users, and their first sign-in with Facebook, with
  the address they have here, links it to their account, once. The links exist only while compatibility mode is on: a
  migration that runs with it off records none, and the first start with it off removes any that remain.
- Extensions in `strapi-server` for `users-permissions`. Move what they do to the end-users plugin or to your own routes.
- `GET /api/users/:id` answering 204 for a missing user. It answers 404.
- The GraphQL role mutations (create, update and delete a role) and the `UsersPermissionsPermission` type. Roles are
  managed in the admin panel.
- `blocked` on another user's record, for a caller whose role does not list the `banned` field. A user still sees it
  on their own record.
- Changing `email` through `PUT /api/users/:id`. The request is refused, and the address changes through
  `/change-email`, which proves the new one belongs to the user.
- Editing their own profile, for the users of a role that could not update users in Users & Permissions. To let a
  role's users edit their profile, grant it in the admin panel (Settings, End users, Roles).
