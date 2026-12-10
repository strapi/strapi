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

Pilot, migrated: `admin/settings`, `migration/seed`, and `tests/core/email/template-table`.
Batch 1, migrated: `admin/migration`, `admin/user-security`, `admin/conditions`,
`content-api/banned-otp-reset`, `content-api/reset-race`, `graphql/permissions`, `compat/users`,
`compat/legacy-tokens`, `graphql/email-templates` and `core/email/templates`.
Batch 2, migrated: `acceptance/condition-matrix`, `admin/roles`, `content-api/policies`,
`content-api/providers`, `compat/auth`, `compat/connect`, `compat/graphql` and `compat/sessions`.
Their rows are gone from the table below.

- `migration/seed`: the first test is moved as is. The second checked that the old harness put
  the shared app's files back; with one app per file there is nothing to put back, so it now
  checks the switch it is the harness for: the same app boots with end-users, without the Users &
  Permissions user, and the memo points at the end user.

The rest, by what they need (instances = boots in the old file):

| Suite                       | Lines | Instances | Needs                                                                         | Class                |
| --------------------------- | ----: | --------: | ----------------------------------------------------------------------------- | -------------------- |
| `content-api/auth`          |  2639 |         5 | Emails (39), register, profile, `NODE_ENV` (see below)                        | per describe, split  |
| `content-api/permissions`   |  3119 |         1 | Fixture types, `jest.fn`, `jest.spyOn(strapi.log.debug)`, 84 `strapi.*` calls | server script, split |
| `migration/after-migration` |   551 |         1 | U&P project, fake OIDC, emails                                                | restart              |
| `migration/check`           |   230 |         3 | U&P project, both plugins on (check mode)                                     | restart              |
| `migration/self-relation`   |    86 |         2 | U&P project with `friends`                                                    | restart              |
| `migration/stores`          |   303 |         1 | U&P project, `jest.spyOn(strapi.log.info)` (server script)                    | restart              |
| `migration/provider-link`   |   559 |         4 | U&P project, fake OIDC, fetch mock, raw database reads                        | restart + db         |
| `migration/migrate`         |   857 |        13 | U&P project, raw database reads (18), `forgetMigration`                       | restart + db         |
| `migration/rollback`        |   411 |        10 | U&P project, raw database reads, migrate then roll back then U&P again        | restart + db         |
| `migration/rehearsal`       |   195 |         2 | 2,000 users inserted with knex, timed; sized by `END_USERS_REHEARSAL_USERS`   | restart + db         |

No suite is without an equivalent, but a few things need care:

- **Helpers batch 2 added** (`utils/`): `compat.ts`, `cookies.ts`, `fake-oidc.ts`, `seedNotes` and
  the `noteAttributes` option of `scaffoldFixtureTypes`, `setSettings`, `reloadEngine`,
  `createSession`, a `banReason` option of `seedUpUser`, and `fixtures/provider-package/`. The route
  and role stand-ins each suite needs are server scripts next to it (`*/server/*.js`).
- **Helpers batch 1 added** (`utils/`): `permissions.ts` (rows, `ENGINE_UIDS`, the default
  Authenticated grants, copied from the plugin), `end-users-fixtures.ts` with its server script
  (`setRolePermissions`, `resetRoles`, `seedUpUser`, `visibleFields`, `createSignedInUser`,
  `emptyTables`), `fixtures.ts` (`scaffoldFixtureTypes`: note, folder, article, tag, organization,
  `shared.seo`), and `totp.ts`. Roles an admin test needs are made with `seed(server, plan)` after
  boot.
- **`NODE_ENV`.** The old instances ran under `NODE_ENV=test`; these servers run `development`.
  Found in batch 1: Better Auth answers 403 to a sign-in or reset without an `Origin` header here,
  so the requests that stand for a front end send `TEST_ORIGIN` (it was never sent before).
  Better Auth skips its origin and CSRF checks under `test`, and `content-api/auth` asserts
  `NODE_ENV === 'test'` to explain a check. Those tests have to be read again: the checks are now
  on, which is closer to production, and the assertion about the environment goes. Batch 2 found
  no other request that needed the header: the compatible routes (`/api/auth/local`, reset,
  confirmation, connect) answered as before without it.
- **`strapi.reload` spies** (`admin/roles`, `admin/conditions`). A condition write asks the server
  to restart. Here it would restart for real, so a server script replaces `strapi.reload` in
  `register` (`admin/server/conditions.js`, `admin/server/roles.js`): nothing restarts, and the
  service goes on refusing writes as it does while the restart is awaited.
- **A boot that must fail** (`content-api/policies`). `setupEndUsersApp` rejects with the server's
  output when the app exits before it is ready, so the test awaits it with `rejects.toThrow(...)`;
  the misconfigured route is chosen by an env var the server script reads.
- **Raw database reads** (`inspectDatabase`, `forgetMigration`, the rehearsal's bulk insert).
  These ran knex in the test process on the app's database, also while no instance was up. See
  "Still to build".

### Still to build

- `inspectDatabase(ctx, fn)`: a knex connection from the test process to the app's database
  (`databaseEnv(app, database)` gives the connection), for state read between restarts. It needs
  `knex` in this workspace's `devDependencies` (the drivers already resolve from the repo root).
  While the server runs, a server script action on `strapi.db.connection` is the alternative.
- `forgetMigration`: that helper, or a server script action, deleting the two store keys, the
  internal migration log rows and the `eu_stg_*` tables.
- A `checkInstance` equivalent: Users & Permissions and end-users both on, migration `'check'`.

## Runtimes

Local, SQLite, one file at a time (the old suite runs files one after the other in one process):

| Suite                          | `tests/api` | here |
| ------------------------------ | ----------: | ---: |
| `admin/settings`               |      11.4 s | 15 s |
| `migration/seed`               |      20.4 s | 32 s |
| `core/email/template-table`    |      10.2 s | 14 s |
| `admin/migration`              |      14.6 s | 16 s |
| `admin/user-security`          |      21.1 s | 24 s |
| `admin/conditions`             |       5.1 s | 31 s |
| `content-api/banned-otp-reset` |       6.7 s | 18 s |
| `content-api/reset-race`       |      10.8 s | 21 s |
| `graphql/permissions`          |       9.4 s | 21 s |
| `compat/users`                 |      17.0 s | 33 s |
| `compat/legacy-tokens`         |      10.4 s | 21 s |
| `graphql/email-templates`      |      10.9 s | 15 s |
| `core/email/templates`         |       4.4 s | 15 s |
| `acceptance/condition-matrix`  |      25.0 s | 35 s |
| `admin/roles`                  |      20.0 s | 22 s |
| `content-api/policies`         |      15.0 s | 23 s |
| `content-api/providers`        |      16.0 s | 65 s |
| `compat/auth`                  |      33.0 s | 53 s |
| `compat/connect`               |      16.0 s | 34 s |
| `compat/graphql`               |      18.0 s | 57 s |
| `compat/sessions`              |      19.0 s | 40 s |

Each file here generates its own app and boots in its own process, which costs a few seconds per
file, and the seed file boots three times (seed, Users & Permissions, end-users). The files run in
parallel, so the three together took 40 s against 42 s. Batch 1 (the ten suites above plus the
pilots, 14 files, 120 tests) took 48 s together here; the old runtimes were measured one file at a
time while another test run shared the machine.

Batch 2 (rows above, from `condition-matrix` down) was measured the same way, the old files one
after the other with `--no-generate-app` and the new ones one file at a time. The files that boot
several apps cost the most: `providers` (four apps, run one after the other in one worker, about
15 s each) and `graphql` (three). Split such a file across workers if it becomes the long pole of
the folder. The whole `tests/plugins/end-users` folder with `tests/core/email` and
`tests/plugins/graphql/email-templates.api-test.ts` (22 files, 257 tests) took 91 s in one run.
