# @strapi/tests-api

The API test suite: Vitest, `*.api-test.ts` files in `tests/api/tests/`. How to run it,
databases, ports and resets: [tests/README.md](../README.md).

```bash
yarn build                                   # once, and after changing packages/
yarn workspace @strapi/tests-api test        # SQLite
TESTS_DATABASE=postgres yarn workspace @strapi/tests-api test
yarn workspace @strapi/tests-api test tests/requests   # one folder or file
```

## A test file

One Strapi instance per file, in its own process, on an empty database. The file writes its
schema and seeds before the boot; nothing restarts Strapi.

```ts
import { afterAll, beforeAll, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { createContentAPIClient, setupApp, SUPER_ADMIN, type TestApp } from '../helpers';

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'articles', // app api-articles-<worker>
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'article',
        attributes: { title: { type: 'string' } },
      });
    },
    seed: {
      adminUsers: [SUPER_ADMIN],
      entries: [{ uid: 'api::article.article', data: { title: 'Hello' } }],
      apiTokens: [{ name: 'read', type: 'read-only' }],
    },
  });
});

afterAll(stopAllServers);

test('reads articles', async () => {
  const api = createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
  expect((await api.get('/articles')).body.data).toHaveLength(1);
});
```

## Helpers (`tests/helpers.ts`)

| Helper                                                                           | What                                                                                                                                                                    |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `await setupApp({ name, scaffold, seed, env, database })`                        | Generate, reset the database, scaffold, seed, boot. Returns `{ app, server, database, seeded }`. `database` defaults to the run's (`TESTS_DATABASE`).                   |
| `await createAdminClient(server, { email, password })`                           | Admin API as a seeded admin user: a real login, so the user's role permissions apply. Also returns `user`.                                                              |
| `createContentAPIClient(server, { token })`                                      | Content API (`/api` prefix) with an API token, a Users & Permissions JWT, or none.                                                                                      |
| `await userLogin(server, { identifier, password })`                              | Users & Permissions login, returns `{ jwt, user }`.                                                                                                                     |
| `createClient(server, { token, prefix })`                                        | The client the two above build on: `get`, `post`, `put`, `patch`, `delete`.                                                                                             |
| `await request(server, path, { method, token, body, query, formData, headers })` | One request. `query` is serialized in Strapi's bracket format (`filters[a][$eq]=b`). `headers` replace the defaults whatever their case (`Authorization` over `token`). |
| `await createWebhookReceiver()`                                                  | Records the webhooks Strapi sends. Wait with `vi.waitFor()`; `close()` it in `afterAll`.                                                                                |
| `SUPER_ADMIN`                                                                    | Seeded by `setupApp` only when `seed` is omitted: a seed plan replaces the default, so list it in its `adminUsers`.                                                     |

`request()` does not follow redirects, like supertest: assert the 3xx and its `location` header.
The login rate limits are off (`userLogin`: 10 per minute and IP), as in the old suite; turn them
on with `POST /api/tests/rate-limit` to test them.

Where `request()` (`fetch`) differs from the old supertest agent:

- It sends `Content-Type: application/json` only with a `body`. A body-less `PUT` or `POST` to a
  controller that reads `ctx.request.body` needs `body: {}`, and a GraphQL `GET` needs the header
  (Apollo's CSRF check answers 400).
- `fetch` refuses a body on `GET`. An empty response (204) reads as `null`, not `{}`.
- `res.headers` is a `Headers`: a missing header reads as `null`, so `toBeDefined()` can't fail.
  Read cookies with `res.headers.getSetCookie()`; Koa writes their attributes in lowercase
  (`path=`, `httponly`).
- The body is read with `Response.text()`, which drops a UTF-8 byte order mark. To assert one,
  `fetch` yourself and decode `arrayBuffer()` with `new TextDecoder('utf-8', { ignoreBOM: true })`.
- Give each multipart file its type (`new File([buffer], name, { type })`): supertest guessed it
  from the extension, and the upload refuses an SVG sent as `application/octet-stream`.
- There is no `OPTIONS`: send preflights with `fetch`.

From `@strapi/tests-shared`, for state no route exposes (setup, cleanup, internal content types):
`await queryDb(server, uid, method, params)` runs `strapi.db.query(uid)[method](params)` in the
server (`findOne`, `findMany`, `count`, `create`, `createMany`, `update`, `updateMany`, `delete`,
`deleteMany`), `await documents(server, uid, method, params)` runs
`strapi.documents(uid)[method](params)` (`findOne`, `findFirst`, `findMany`, `count`, `create`,
`update`, `delete`, `publish`, `unpublish`, `discardDraft`, `clone`). Other methods are rejected:
add them to `shared/test-plugin/lib/data.js` when a test needs one. `uid` is a content type, a
component or a database-only model (`strapi::core-store`, `strapi::webhook`), not a join table:
read relation state through `populate`.
Check what a test is about through the API it tests. Server errors come back as `TestDataError`
with Strapi's error name.

Helpers of a single domain live next to its tests, in a `utils/` folder:
`tests/core/mcp/utils/mcp-client.ts` sends JSON-RPC over `POST /mcp` with an admin token, and
asserts which layer a failure comes from (JSON-RPC error, input validation, handler).

### Server scripts

What no route reaches and `queryDb` / `documents` don't cover (transactions, the knex
connection, the schema inspector, query scopes, lifecycles, document service middlewares, log
calls) runs in the server, in a **server script**: a CommonJS file next to the test, in a
`server/` folder, copied into the app before boot.

```js
// tests/core/database/server/transactions.js
module.exports = {
  bootstrap({ strapi }) {}, // optional: runs in the test plugin's bootstrap (lifecycle subscribers)
  actions: {
    async getKey({ strapi }) {
      const [row] = await strapi.db
        .queryBuilder('strapi::core-store')
        .select(['key'])
        .where({ id: 1 })
        .execute();
      return row.key;
    },
  },
};
```

```ts
scaffold(app) {
  scaffoldServerScript(app, path.join(__dirname, 'server/transactions.js')); // name: 'transactions'
},
// ...
expect(await runInServer(ctx.server, 'transactions', 'getKey')).toBe('…');
```

- An action gets `({ strapi, serializeError }, args)` and returns JSON. The module stays loaded
  for the life of the server, so module variables keep state between actions (a registered scope,
  captured log calls).
- An error it throws comes back as a `ServerScriptError` with the same `name`, `message` and
  `details` (and `serverStack`): `rejects.toMatchObject({ name: 'SavepointError' })` works.
- A `register({ strapi })` hook runs in the test plugin's register, **after** Strapi has created
  its database: set database config (`acquireConnectionTimeout`…) with
  `scaffoldConfig(app, 'database', …)` instead.
- The copy can't require files next to the original: require packages only, listed in this
  workspace's `devDependencies` (they resolve from the repo root).
- Keep the assertions in the test. An action does what the old test did with `strapi` and
  returns what it saw, including the outcome of a call expected to throw.
- `register` runs after the core plugins registered and before their bootstrap. That is where to
  patch an upload provider, add a GraphQL extension
  (`strapi.plugin('graphql').service('extension').use()`, before the plugin builds its schema),
  change a content type attribute, add an SSO provider (then call
  `strapi.service('admin::passport').init()` again), register a custom condition (it throws once
  Strapi is loaded), or wrap `strapi.log.warn` to catch boot warnings.
- Results go through JSON: `undefined` comes back as `null` and dates as strings. Return
  `{ value }` when `null` and `undefined` must differ.
- Actions run inside a content API request. To emit an event with no request context, as a cron
  job would: `strapi.requestContext.run(undefined, () => strapi.eventHub.emit(name, payload))`.
- A value the server reads from `process.env` on each request (`NODE_ENV` for webhook URLs) is
  changed by an action, and restored by another.

### Scaffolders added for the API suite

- `scaffoldDependency(app, '@strapi/plugin-graphql')`: adds a repo package to the app's
  `package.json`, so Strapi loads the plugin. The test apps only have Users & Permissions.
- `scaffoldContentType` refuses a content type routed at `/api/tests` (`pluralName: 'tests'`):
  its `GET /api/tests/:id` would answer instead of the test plugin, and the server fails its
  edition check with a 403.
- `scaffoldContentType` writes the schema `options` other than `draftAndPublish`
  (`{ noStageAttribute: true }`) and the schema `config`
  (`{ attributes: { title: { hidden: true } } }` hides a field in the Content Manager), as the
  old builder did.

## Debugging a failing test

```bash
yarn workspace @strapi/tests-api test <file> -t "<test name>"   # one test; --bail 1 stops at the first failure
yarn workspace @strapi/tests-api test <file> --inspect-brk --no-file-parallelism   # attach a debugger to port 9229
```

- **What Strapi printed**: a failed boot or seed throws with the last lines of the server output.
  For a failing request, take a mark before it and print what came after:
  `const mark = ctx.server.logMark();` then `console.log(ctx.server.logs(mark))`. The server keeps
  its last 200 KB of output.
- **The app** stays in `test-apps/next/api-<name>-<worker>` after the run, until the next run of
  the file generates it again. Read its schemas and config there, and on SQLite its database
  (`.tmp/data.db`).
- **The debugger** (`chrome://inspect`, or a VS Code "Attach" configuration) stops in the test and
  its helpers only: Strapi runs in another process. To see a value in Strapi, return it from a
  [server script](#server-scripts) action.

## Coming from the legacy API suite

| Old suite (`api-tests/*`)                       | Here                                                                                                                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createStrapiInstance()` + `strapi.destroy()`   | `setupApp()` + `stopAllServers()`                                                                                                                                                              |
| `createTestBuilder().addContentTypes().build()` | `scaffold` of `setupApp` (`scaffoldContentType`, `scaffoldComponent`)                                                                                                                          |
| `builder.addFixtures()`                         | `entries` of the seed plan, or `seed(server, plan)` in a test                                                                                                                                  |
| `createAuthRequest({ strapi, userInfo })`       | `createAdminClient(server, credentials)`, user seeded in `adminUsers`                                                                                                                          |
| `createContentAPIRequest()` (auth bypassed)     | `createContentAPIClient(server, { token })`: seed an API token                                                                                                                                 |
| `createRequest()`                               | `createClient(server)` or `request()`                                                                                                                                                          |
| `createUtils(strapi).createRole/createUser…`    | `adminRoles` and `adminUsers` of the seed plan, or the admin API                                                                                                                               |
| `strapi.db.query()`, `strapi.documents()`       | `queryDb()`, `documents()`                                                                                                                                                                     |
| any other `strapi.*` (transactions, knex, logs) | an action of a [server script](#server-scripts), `runInServer()`                                                                                                                               |
| `createStrapiInstance({ bootstrap })`           | `bootstrap` of a server script                                                                                                                                                                 |
| `createStrapiInstance({ register })` on config  | `scaffoldConfig()` (database config is read before any plugin registers)                                                                                                                       |
| `jest.spyOn(strapi.log, 'error')`               | a server script action that wraps `strapi.log.error` and returns the calls                                                                                                                     |
| `jest.useFakeTimers()` + `jest.setSystemTime()` | a server script that freezes `Date` in the server (`tests/plugins/content-releases/server/frozen-clock.js`) and `vi.useFakeTimers({ toFake: ['Date'] })` in the test, at the same time         |
| `documents.use()`, `db.lifecycles.subscribe()`  | a server script action that adds them after boot, with their state set by other actions (`tests/plugins/content-releases/server/releases.js`)                                                  |
| `dotenv` + `DATABASE_CLIENT` for DB conditions  | `databaseFromEnv().client` with `describe.skipIf` / `test.skipIf`                                                                                                                              |
| `strapi.eventHub.on()`, webhook events          | `createWebhookReceiver()` and a webhook created through the admin API, for the events webhooks accept (`entry.*`, `media.*`; EE only: `releases.publish`, `review-workflows.updateEntryStage`) |
| `strapi.eventHub.on()`, other events            | a server script action that subscribes (`strapi.eventHub.subscribe`) and another that returns what it saw (`tests/core/mcp/server/mcp-audit-logs.js`)                                          |
| `describeOnCondition(edition === 'EE')`         | `describeEE()` / `describeIfFeature()` from `@strapi/tests-shared/vitest`                                                                                                                      |
| `rq.asHTTPS()`                                  | `headers: { 'x-forwarded-proto': 'https' }`, with Koa's proxy trust on in the app's server config                                                                                              |
| `strapi.config.get()`                           | `GET /api/tests/config?path=<path>`, which returns `{ value }`                                                                                                                                 |
| `strapi.config.set()` in a test                 | a server script action, for values read on each request (upload security, REST query limits); `scaffoldConfig()` / `scaffoldPlugin()` for values read at boot                                  |
| `jest.mock()` of an upload provider             | `register` of a server script that patches `strapi.plugin('upload').provider` (`tests/core/upload/content-api/server/upload-signing.js`)                                                       |
| `withMockedFetch()` (`api-tests/mock-fetch`)    | a server script that replaces `globalThis.fetch` in the server (`tests/core/upload/admin/server/file-upload-and-url-import.js`)                                                                |
| `jest.useFakeTimers({ advanceTimers: true })`   | `@sinonjs/fake-timers` with `shouldAdvanceTime: true` in a server script, uninstalled after each test (`tests/core/upload/admin/server/ai-metadata-jobs.js`)                                   |
| a custom Jest timezone environment              | `setupApp({ env: { TZ } })`, and assert the server's zone, not the runner's                                                                                                                    |
| `restart()` after a Content-Type Builder change | `vi.waitFor()` a new `bootId` from `GET /api/tests/boot` (the worker restarts), then new clients                                                                                               |
| `targetAttribute` of the test builder           | both sides scaffolded (`inversedBy` / `mappedBy`); on a plugin content type, the other side goes in `src/extensions/<plugin>/strapi-server.js`                                                 |
| `expect.toBeISODate()`, `expect.stringOrNull()` | `expect.toSatisfy(fn)`, `expect.toBeOneOf([expect.any(String), null])`                                                                                                                         |
| `%p` in `test.each` names                       | `%j` (Vitest has no `%p`)                                                                                                                                                                      |

What has no equivalent yet:

- code that must run before Strapi creates its database or its services, for example faking
  license feature options that a plugin reads at boot. When the plugin reads the license on each
  call, shadow `strapi.ee` in the `register` of a server script instead (review workflows limits:
  `tests/core/review-workflows/server/license-limits.js`).

## Migrating a domain

The legacy API suite (`tests/api/<path>/<name>.test.api.(js|ts)`, run by Jest) moved here domain
by domain (`core/database` first, then the EE pilot `core/review-workflows`). A migration PR moved
the tests of a domain and deleted the old files. The legacy suite and its runner are gone; an open
PR that still adds a `*.test.api.(js|ts)` file moves it here, and CI fails the PR until it does.
What follows explains how the migrated tests relate to the old ones.

- **Same place, new suffix**: `tests/api/<path>/<name>.test.api.(js|ts)` becomes
  `tests/api/tests/<path>/<name>.api-test.ts`, in TypeScript (`tests/api/core/database/db.test.api.js`
  → `tests/api/tests/core/database/db.api-test.ts`). Server scripts go in a `server/` folder next
  to it.
  One exception: `tests/api/tests/strict-types/` groups the tests that compare service results
  with their strict types across domains, because they share one compiler-based comparison
  (`utils/shapes.ts`) and their TypeScript probes are compiled into server scripts
  (`utils/probe-script.ts`).
- **Moved, not rewritten**: a migrated test keeps its name, intent and assertions. What changes
  is how it reaches Strapi: the app from `setupApp`, the schema from scaffolders, data from the
  seed plan or `queryDb`, requests through the clients, everything else through a server
  script. A test file that reset rows between tests keeps doing it, on one app per file.
- **Public API first**: use the clients for what the test checks when a route exists. When the
  internal API is what the domain is (the database layer: `strapi.db.query`, transactions), call
  it through `queryDb` or a server script, and say so at the top of the file.
- **No auth bypass**: the old `createContentAPIRequest` skipped the content API auth. Seed a
  `full-access` API token and use it for content API and `/graphql` requests.
- **Check what the test relied on**: the old test app was not this one.
  - Its plugins (GraphQL, documentation, cloud) are not here: add them with
    `scaffoldDependency`.
  - The old content API agent ran with `STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE=true`; this app
    doesn't. Queries in the v4 shape (`data { attributes }`) need
    `setupApp({ env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' } })`. Leave it unset
    otherwise: the plugin reads the raw string, so `'false'` turns v4 mode on too.
  - The old `createAuthRequest` never logged in, and opened one more admin session. Seeded admin
    users need a password, and session counts change. In EE, each `createAdminClient` login
    writes an `admin.auth.success` audit row after the response: wait for it before counting
    rows.
  - The old `createStrapiInstance` set `server.proxy.koa: true` and short admin session
    lifespans. This app runs on the product defaults: scaffold them when a test needs them.
  - The old app was seeded after its first boot. A seed plan runs before it, so the boot's
    permission cleanup sees seeded roles, and the default Editor and Author roles only get
    permissions for the content types scaffolded before boot. Roles the old file created in the
    middle of a file go through `seed(ctx.server, plan)` at the same point, to keep the counts.
  - The old `addFixtures` wrote raw rows (own `documentId`, draft and published rows,
    `publishedAt: null`). Replay them with `queryDb(server, uid, 'create')`: the seed plan goes
    through the Document Service.
  - Content types named `test` (route `/api/tests`) collide with the test plugin: rename them,
    and the tables or assertions that follow from the name.
- **Look for assertions that never ran**: an `expect` inside a `try` whose `catch` swallows
  everything (`expect('this should not be reached').toBe(false)`, or a check in the middle of a
  transaction callback) passes whatever happens. Move the observed value out (the action returns
  it) and assert it in the test: `core/database` had one such assertion that was wrong.
- **DB-specific tests keep their condition**: `describe.skipIf(databaseFromEnv().client !==
'postgres')`. They run in the CI job of that database.
- **Check the setup too**: a setup request whose status nobody reads can fail and leave the test
  proving nothing. `core/review-workflows` moved entries with a Content Manager update sent to the
  numeric `id` (404 for every entry), so its "moved to the nearest stage" check passed on entries
  that never left that stage. Assert the status of setup requests.
- **A step in the middle of a run** (the old suite paused a publish on a promise): the server
  script keeps named signals. A pause sends one when it is reached, then waits for another; the
  test waits for and sends them through actions, which keep their HTTP request open
  (`tests/plugins/content-releases/server/releases.js`).
- **Code a plugin runs on a boot hook** (the content releases migrations, on
  `strapi::content-types.afterSync`): call the hook from a server script as the boot does,
  instead of importing the function from the package's source.
- **Long files**: a local `rq({ url, method, body, qs })` adapter over the admin client keeps the
  old file's request calls as they were (`tests/plugins/content-releases/releases.api-test.ts`).
- **Loops over a response**: `every()` or a `forEach` of `expect` passes on an empty list. Assert
  the length first.
- **GraphQL**: assert only fields the query selects (an unselected one reads `undefined`). A
  nullable field is also `null` when the request is refused: assert `errors` is undefined next
  to it.
- **Side effects that land after the response** (`entry.*` on commit, `admin.auth.*`, forgot
  password): wait for presence with `vi.waitFor()`. For absence, wait on a signal from a server
  script (the count of finished emits), not a sleep, and check the test fails when the write
  comes late (`tests/core/admin/ee/audit-logs/server/auth.js`).
- **Races**: SQLite serializes queries, not requests, so a race test that passes on SQLite says
  nothing about Postgres or MySQL.
- **First boot**: `setupApp` boots once to seed. A test about what the first boot does builds
  its app with `generateApp`, `resetDatabase`, the scaffolders and `startServer`.
- **A seeded role with a custom condition**: if the condition isn't registered when the seed
  runs, the role ends up unrestricted, silently. Keep a test that expects the 403.

### EE-only domains

What the `core/review-workflows` pilot settled, for content releases, audit logs and the other
EE domains:

- **Gate the file, not each test**: boot in a top-level `beforeAll`, and put the tests in
  `describeIfFeature('<feature>', () => ctx?.server, …)`. A CE run skips every test, so Vitest
  skips the file's hooks too and nothing boots. A second feature (`audit-logs` and
  `review-workflows`) is a `requireServerFeature()` in the block's `beforeAll`.
- **Drop the edition branches**: `if (hasRW) … else expect(404)` and `describeOnCondition` had a
  CE half. The block only runs where the feature is, so keep the EE half.
- **Package constants**: `import/no-relative-packages` refuses `../../packages/...`, and the
  packages export no `server/src` paths. Copy the values the tests use into a `constants.ts` next
  to them. A package helper that needs `strapi` (`getWorkflowContentTypeFilter` reads the
  dialect) becomes a function of `ctx.database.client`.
- **Fixtures**: roles and users the old file made with `createUtils` go in the seed plan
  (`adminRoles` with a `code`, then `adminUsers` with that code). A permission change in the
  middle of a test is `PUT /admin/roles/:id/permissions`.
- **`jest.spyOn` on a service** (slow database, call count): a server script action wraps the
  method, another restores it and returns the calls (`server/slow-stage-moves.js`).
- **Side effects that only admin requests have** (audit logs): the test plugin's routes are
  content API routes, so a service called through a server script or `queryDb` writes no audit
  row. Use that for setup and for "no request" cases; use the admin client for what must be
  logged.
- **Cleanup for the next file goes**: `afterAll` blocks that deleted fixtures or restored the
  default workflow for the next file of the shared app have nothing to do with one app per file.
  So do the order dependencies between files.
- **CI**: the api EE legs run on SQLite, Postgres and MySQL, on pushes and local-branch PRs (the
  license secret). Each edition and database runs in 3 jobs: Vitest splits the test files across
  them (`--shard`).

Checklist for each migration PR:

1. **Inventory**: every legacy test of the migrated files, and where it went (file and test
   name), or why it was dropped. List the skipped tests and `test.todo` with what you did
   (kept, fixed, dropped).
2. **Delete the legacy files** in the same PR, and the legacy helpers only they used. Update
   the references to their paths (contributor docs, comments).
3. **Runtime**: give the runtime of the migrated files next to the legacy baseline (the legacy
   runner is gone: take it from the old file's last CI run).
4. **Check that each migrated test can fail**: break what it checks (a fixture row, the scope it
   tests, a step of the transaction) and see it fail on the assertion it exists for.
5. **Run it on SQLite, Postgres and MySQL** (`TESTS_DATABASE`, with
   `docker-compose -f docker-compose.dev.yml up -d`), or say which ones only CI ran.
