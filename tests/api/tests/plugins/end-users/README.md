# end-users API tests

How the end-users suites moved from `tests/api/plugins/end-users` (Jest, Strapi in the test
process) to here (Vitest, one Strapi process per app). Read
[the suite README](../../../README.md) first; this covers what is particular to end-users.

## The harness (`utils/`)

| Export                                                                                        | What                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `setupEndUsersApp({ name, pluginConfig, profileAttributes, ...setupApp })`                    | `setupApp` with `scaffoldEndUsers` before the file's own `scaffold`. Seed admin users as usual (`SUPER_ADMIN` too); end users are signed up through the API.                                                                   |
| `scaffoldEndUsers(app, { pluginConfig, profileAttributes })`                                  | The plugin as a dependency, Users & Permissions off, `secret`, rate limit off, migration off, `admin.secrets.encryptionKey`, the email capture script, and the profile extension. `pluginConfig` is merged over the defaults.  |
| `scaffoldProfileAttributes(app, attributes)`                                                  | `src/extensions/end-users/content-types/profile/schema.json`, the stock `user` plus the project's attributes, as the Content-Type Builder writes it.                                                                           |
| `sentEmails(server)`, `clearSentEmails(server)`, `emailsAfter(server, n)`                     | The emails the app sent (`server/end-users-emails.js`). `emailsAfter` waits for `n` of them.                                                                                                                                   |
| `replaceScaffoldedConfig(app, name, values)`                                                  | Rewrites a scaffolded config file instead of merging into it, for a restart with another plugin config. A shared `scaffoldConfig(..., { replace: true })` would replace it.                                                    |
| `setupUsersPermissionsProject({ name, refresh, friends })`                                    | Generates the file's app, boots it with Users & Permissions, seeds the project through the plugin (`server/users-permissions-project.js`) and returns `{ ...TestApp, project }`. The server keeps running.                     |
| `scaffoldMigratedProject(app, project, { migration, pluginConfig })`                          | The same app as end-users sees it: no Users & Permissions extension, the memo pointing at the end user, compat on with the project's secret, migration on unless told otherwise. Call it in `server.restart({ beforeStart })`. |
| `scaffoldUsersPermissionsProject(app, { jwtSecret, refresh, friends })`                       | The app back as Users & Permissions serves it (after a rollback), with end-users off.                                                                                                                                          |
| `setSettings(server, patch)`, `reloadEngine(server)`, `createSession(server, userDocumentId)` | The settings service's `set`, a rebuild of the engine after a sign-up change, and a session token without a sign-in (all server script actions of `end-users-fixtures.js`).                                                    |
| `seedNotes(server, { users, folders, notes, seed })`                                          | Folders and notes owned by the given users, in one transaction in the server. `scaffoldFixtureTypes(app, { noteAttributes })` adds attributes to the note.                                                                     |
| `compatConfig()`, `mintOldRefreshToken(server, userId, deviceId)`                             | The plugin config with the compatibility mode on; an old refresh session (needs `compat/server/legacy-tokens.js` in the app).                                                                                                  |
| `cookiesOf(res)`, `jar(...)`                                                                  | The cookies of a response as a client sends them back, and cookie headers joined (`cookies.ts`).                                                                                                                               |
| `startFakeOidc()`                                                                             | The fake OpenID Connect issuer (`fake-oidc.ts`), in the test process.                                                                                                                                                          |
| `constants.ts`                                                                                | UIDs, `TEST_PASSWORD`, `TEST_ORIGIN`, `bearer()`, and the stock profile and Users & Permissions user schemas, copied from the packages (which export no `server/src` paths).                                                   |

Decisions:

- **Config is a file.** `pluginConfig` is JSON written to `config/env/development/plugins.js`. A
  function (a `rateLimit.customRules` rule, a Better Auth option from `defineAuth()`) goes in the
  `register` of a server script: `strapi.config.set('plugin::end-users.<path>', fn)`. The test
  plugin is declared in `config/plugins.js`, so Strapi registers it before end-users (which is an
  installed dependency) and the value is in place when the plugin reads it. Validation of the
  config has already run by then, so such a value is not validated.
- **Several configs in one old file.** The old files boot one instance per top-level `describe`.
  Here each of those `describe` blocks calls `setupEndUsersApp` in its `beforeAll` and
  `stopAllServers` in its `afterAll`: the blocks run one after the other on the worker's port, and
  the file keeps its tests in place. Split a file only when it is long enough that its blocks
  should run on parallel workers (`content-api/auth`, `content-api/permissions`).
- **Users & Permissions, then end-users on the same database.** `setupUsersPermissionsProject`
  boots the Users & Permissions app and seeds it; `ctx.server.restart({ beforeStart })` with
  `scaffoldMigratedProject` boots the same app and database with end-users. The old harness put
  the shared app's files back after each instance; there is nothing to put back here. A file that
  boots several times (`migrate`, `rollback`) restarts once per old instance, rewriting the files
  in `beforeStart`. After `resetDatabase` in a `beforeStart`, seed `SUPER_ADMIN` again with
  `seedApp` there, before the boot.
- **The fake OpenID Connect issuer** stays in the test process (`startFakeOidc()` listens on
  127.0.0.1, which the server process reaches). Stop it in `afterAll`.
- **The provider package fixture** moves to `fixtures/provider-package/` next to these files, and
  is named by its path in `providers: [...]` (`path.join(__dirname, '..', 'fixtures', 'provider-package')`): the server requires it, and its
  `require('@strapi/plugin-end-users/providers')` resolves from the repo root.
- **Fetch mocking** is a server script that replaces `globalThis.fetch` in the server, as
  `tests/core/upload/admin/server/file-upload-and-url-import.js` does.
- **No ES module bridge.** The plugin `require()`s ES modules, which Jest refused; the server is
  plain Node (22.12 or later), so `import-esm.js` and the `jest.doMock` bridge are gone.

## From the old helpers

| `tests/api/plugins/end-users/utils`                                                       | Here                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createEndUsersInstance({ pluginConfig })`                                                | `setupEndUsersApp({ name, pluginConfig })`                                                                                                                                                      |
| `createEndUsersInstance({ register, bootstrap })`                                         | `register` / `bootstrap` of a server script next to the test (`scaffold: (app) => scaffoldServerScript(app, ...)`)                                                                              |
| `createEndUsersInstance({ builder })`, `fixtures.ts` models                               | `scaffoldContentType` / `scaffoldComponent` in `scaffold`; a relation to `plugin::end-users.user` is written one way, as before                                                                 |
| `profileAttributes`, `extendProfile()`                                                    | `profileAttributes` of `setupEndUsersApp`, or `scaffoldProfileAttributes`                                                                                                                       |
| `createEndUsersInstance({ fakeOidc })`                                                    | `startFakeOidc()` (`utils/fake-oidc.ts`) in the test process, `oidc.stop()` in `afterAll`, after `stopAllServers()`                                                                             |
| `email-capture-provider.js`: `sentEmails`, `clearSentEmails`                              | `sentEmails(server)`, `clearSentEmails(server)`                                                                                                                                                 |
| `wait.ts`: `emailsAfter`, `until`, `holds`                                                | `emailsAfter(server, n)`; `vi.waitFor()` for `until`. For `holds` (absence), wait on a later event that must arrive, not on a sleep.                                                            |
| `TEST_SECRET`, `TEST_ENCRYPTION_KEY`                                                      | Same names, built at run time, in `setup-end-users-app.ts`                                                                                                                                      |
| `permissions.ts`: `TEST_PASSWORD`, `TEST_ORIGIN`, `bearer`                                | `constants.ts`                                                                                                                                                                                  |
| `permissions.ts`: `setRolePermissions`, `resetRoles`, `emptyTables`, `createSignedInUser` | Port when the first file needs them: the role service calls become a server script action, sign-up stays HTTP. `emptyTables` and `resetRoles` between files go: each file has a fresh database. |
| `seedUsersPermissionsProject()` + `usersPermissionsInstance()`                            | `setupUsersPermissionsProject({ name })`                                                                                                                                                        |
| `migratedInstance(project, { migration })`                                                | `ctx.server.restart({ beforeStart: () => scaffoldMigratedProject(ctx.app, ctx.project, { migration }) })`                                                                                       |
| `checkInstance()`                                                                         | A restart with `scaffoldUsersPermissionsProject` plus end-users on, `migration: { fromUsersPermissions: 'check' }` (to write)                                                                   |
| `forgetMigration()`, `inspectDatabase()`, `reset-database.ts`                             | `resetDatabase(app, database)` for a clean start. Raw reads of the database: see "Still to build"                                                                                               |
| `removeProjectTypes()`, `useFriendsRelation()`                                            | Gone: the app is the file's own. `friends` is an option of `setupUsersPermissionsProject`                                                                                                       |
| `legacy-tokens.ts`: `makeLegacySecret`, `signLegacyJwt`                                   | `setupUsersPermissionsProject` makes the secret; `signLegacyJwt` is exported from `users-permissions-project.ts`                                                                                |
| `legacy-tokens.ts`: `mintOldRefreshToken(strapi, ...)`                                    | `mintOldRefreshToken(server, userId, deviceId)` of `utils/compat.ts`: an action of `compat/server/legacy-tokens.js`                                                                             |
| `totp.ts`                                                                                 | Copy as is: it only computes codes                                                                                                                                                              |
| `mock-fetch.js`                                                                           | A server script that replaces `globalThis.fetch`                                                                                                                                                |
| `import-esm.js`                                                                           | Gone                                                                                                                                                                                            |
| `compat.ts`: `compatConfig`                                                               | `utils/compat.ts`, as is (it builds JSON). `seedUpUser` (creates an end user and its credential account) is a server script action of `end-users-fixtures.js`                                   |

## The suites

Every end-users suite of `tests/api` is here, with its test names and counts unchanged. The
largest were split by top-level `describe`, because CI splits files, not tests, across workers
and shards, so one long file is the long pole: `content-api/auth` into eight `auth-*` files,
`content-api/permissions` into seven `permissions-*` files, `migration/migrate` into
`migrate-start`, `migrate-resume`, `migrate-schema-sync` and four `migrate-stops-*`,
`migration/check` into `check-report` and `check-data`, `content-api/providers` into
`providers-admin` and `providers-linking`, and the two small `describe` blocks of
`compat/graphql` into `graphql-login-options`. Keep a file under about 90 seconds alone.

- `migration/seed`: the first test is moved as is. The second checked that the old harness put
  the shared app's files back; with one app per file there is nothing to put back, so it now
  checks the switch it is the harness for: the same app boots with end-users, without the Users &
  Permissions user, and the memo points at the end user.

Things that needed care:

- **`NODE_ENV`.** The old instances ran under `NODE_ENV=test`; these servers run `development`.
  Better Auth answers 403 to an email or username sign-in without an `Origin` header here, so the
  requests that stand for a front end send `TEST_ORIGIN`. Better Auth also skips its origin and
  CSRF checks under `test`: the test that refuses a cookie session from an untrusted origin keeps
  its intent through `serverNodeEnv`, which asserts the server is not running under `test`. The
  migration file plan counts as development only with `NODE_ENV=development` and `autoReload` on,
  so the `check` tests set both explicitly (`setEnvironment`).
- **`strapi.reload` spies** (`admin/roles`, `admin/conditions`). A condition write asks the server
  to restart. Here it would restart for real, so a server script replaces `strapi.reload` in
  `register` (`admin/server/conditions.js`, `admin/server/roles.js`).
- **A boot that must fail** (`content-api/policies`, `migration/migrate`, `migration/check`).
  `setupEndUsersApp` rejects with the server's output when the app exits before it is ready;
  `migrateFails` and `checkModeFails` return only what that start printed.
- **Database state with no server up** (after a refused start, a rollback, a patched record).
  `migrationDb(target)` runs the operation as a server script action on `strapi.db.connection`
  while the server is up, and in a small node process with its own knex connection
  (`utils/server/migration-db-cli.js`) while it is down. `knex` resolves from the repository root;
  nothing was added to this workspace's dependencies.
- **Plugin internals** (`stores`, `provider-link`) are loaded by their server scripts from the
  plugin's `dist/`, so the plugin has to be built.

Helpers, beyond the harness table above:

- `permissions.ts`, `end-users-fixtures.ts` (with its server script), `fixtures.ts`, `totp.ts`,
  `compat.ts`, `cookies.ts`, `fake-oidc.ts`, and `fixtures/provider-package/`.
- `content-api-request.ts` (`createRq`, the old `rq` shape), `content-api-strapi.ts` (`dataOf`,
  the old `strapi.documents` / `strapi.db.query` call shape), `content-api-auth.ts`
  (`setupAuthApp`, `setupEndpointsApp`, `endpointKit`), `content-api-permissions.ts`
  (`setupPermissionsApp`, `permissionsKit`, `grant`), with their server scripts in `utils/server/`.
- `migration-app.ts` (`migrate`, `migrateFails`, `usersPermissionsAgain`, `checkMode`,
  `checkModeFails`, `dbOf`, store, service and record calls), `migration-db.ts` (`migrationDb`),
  and `users-permissions-project.ts` (`setupUsersPermissionsProject`,
  `reseedUsersPermissionsProject`).

The old helpers in `tests/api/plugins/end-users/utils/` went with the legacy `/tests` folder, and so
did `packages/plugins/end-users/scripts/adapter-races.ts`, a database race rehearsal that ran by hand
on Postgres and MySQL through the old runner. It has no equivalent here yet.

## Runtimes

Local, SQLite, one file at a time (the old suite runs files one after the other in one process):

| Suite                               | `tests/api` |            here |
| ----------------------------------- | ----------: | --------------: |
| `admin/settings`                    |      11.4 s |            15 s |
| `migration/seed`                    |      20.4 s |            32 s |
| `core/email/template-table`         |      10.2 s |            14 s |
| `admin/migration`                   |      14.6 s |            16 s |
| `admin/user-security`               |      21.1 s |            24 s |
| `admin/conditions`                  |       5.1 s |            31 s |
| `content-api/banned-otp-reset`      |       6.7 s |            18 s |
| `content-api/reset-race`            |      10.8 s |            21 s |
| `graphql/permissions`               |       9.4 s |            21 s |
| `compat/users`                      |      17.0 s |            33 s |
| `compat/legacy-tokens`              |      10.4 s |            21 s |
| `graphql/email-templates`           |      10.9 s |            15 s |
| `core/email/templates`              |       4.4 s |            15 s |
| `acceptance/condition-matrix`       |      25.0 s |            35 s |
| `admin/roles`                       |      20.0 s |            22 s |
| `content-api/policies`              |      15.0 s |            23 s |
| `content-api/providers` (2 files)   |      16.0 s |    31–34 s each |
| `compat/auth`                       |      33.0 s |            53 s |
| `compat/connect`                    |      16.0 s |            34 s |
| `compat/graphql` (2 files)          |      18.0 s |    22–33 s each |
| `compat/sessions`                   |      19.0 s |            40 s |
| `content-api/auth` (8 files)        |       134 s | up to 79 s each |
| `content-api/permissions` (7 files) |      40.5 s |    34–52 s each |
| `migration/after-migration`         |        27 s |            47 s |
| `migration/check` (2 files)         |        24 s |    22–30 s each |
| `migration/self-relation`           |        21 s |            39 s |
| `migration/stores`                  |        22 s |            38 s |
| `migration/provider-link`           |        26 s |            46 s |
| `migration/migrate` (7 files)       |       173 s |    32–89 s each |
| `migration/rollback`                |        55 s |            86 s |
| `migration/rehearsal`               |        25 s |            43 s |

Each file here generates its own app and boots in its own process, which costs a few seconds per
file, and the seed file boots three times (seed, Users & Permissions, end-users). The files run in
parallel, so the three together took 40 s against 42 s. Batch 1 (the ten suites above plus the
pilots, 14 files, 120 tests) took 48 s together here; the old runtimes were measured one file at a
time while another test run shared the machine.

Batch 2 (rows above, from `condition-matrix` down) was measured the same way, the old files one
after the other with `--no-generate-app` and the new ones one file at a time. The files that boot
several apps cost the most, and were split across workers once they were the long pole of the
folder (`providers`, `graphql`, `check`, `migrate`; see "The suites"). The split rows give the
range of the single-file runtimes of the new files. The whole `tests/plugins/end-users` folder
with `tests/core/email` and `tests/plugins/graphql/email-templates.api-test.ts` (54 files, 494
tests) takes 150–250 s in one run depending on what else the machine is doing, against 471 s for the 45 files before the split.

`migration/migrate` boots about thirty times (each a real process of 10–14 s). It is seven files:
`migrate-start` (the start control and the first boot), `migrate-resume` (earlier work left
behind), `migrate-schema-sync`, and four `migrate-stops-*` (a start that fails on one kind of SQL
statement, then finishes on the next start). What the stops files share is `utils/migrate-kit.ts`
(`stopsPartWay`, `SEVERAL_BOOTS`, `storedRecord`). A file that boots an app takes the project the
app was set up with: it seeds again only for a group that follows another.

Things that depend on the machine and not on the code, learned from runs of the whole folder:

- **A case that boots the app several times** (`migrate-stops-*`, `check-data`, the second `seed`
  case) takes 35–60 s with the other files running, and the default timeout is 60 s. They pass
  `SEVERAL_BOOTS` (180 s) as their own timeout. A timeout is not raised for a wait that is not a
  boot.
- **A one-time code of the previous period** is good until the end of the current 30-second
  period. A machine running many apps answers seconds late, so a code worked out in the last
  seconds of a period reached the server in the next one and was refused (`auth-second-factor`,
  "takes a code from the period before this one once"). `settledTotpFromUri` (`utils/totp.ts`)
  waits for a period with eight seconds left before it works that code out; use it for any code
  of `-1`.
- **`auth-lockout-database` waits 62 s**, which no config shortens: Better Auth's database rate
  limiter deletes the rows older than the longest of its windows, and its own rules for the
  password-reset and verification-email routes are 60 s whatever `rateLimit` says.
