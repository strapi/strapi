# /tests

The API, E2E (ui) and CLI test suites, which share one foundation (`shared/`), and the v4 → v5
migration suite. Unit and frontend tests live next to the code, in the `__tests__/` folders of
each package.

| Workspace    | Package                   | Runner                                                                                        |
| ------------ | ------------------------- | --------------------------------------------------------------------------------------------- |
| `shared/`    | `@strapi/tests-shared`    | Foundation: app lifecycle, scaffolders, seeders, DB resets, test plugin                       |
| `ui/`        | `@strapi/tests-e2e`       | Playwright, `*.ui-test.ts` ([README](ui/README.md))                                           |
| `api/`       | `@strapi/tests-api`       | Vitest, `*.api-test.ts` ([helpers](api/README.md))                                            |
| `cli/`       | `@strapi/tests-cli`       | Vitest, `*.cli-test.ts` ([README](cli/README.md))                                             |
| `migration/` | `@strapi/tests-migration` | v4 → v5 upgrade of `examples/complex`, `yarn test:migrations` ([README](migration/README.md)) |
| `types/`     | `@strapi/tests-types`     | node:test and the TypeScript compiler API, no app ([run](#type-checks))                       |

## Run

```bash
yarn install
yarn build                              # once, and again after changing anything under packages/
yarn nx run @strapi/tests-api:test
yarn nx run @strapi/tests-cli:test
yarn nx run @strapi/tests-e2e:test      # builds the admin of its app when it changed, about 10 s
yarn nx run @strapi/tests-shared:test:unit:vitest  # unit tests of the shared foundation, no app
```

The ui suite also runs with `npx playwright test`, UI mode (`--ui`) and the VS Code extension,
on Chromium locally and on Chromium and WebKit in CI. See the [ui README](ui/README.md).

- **Build first.** The apps run the workspace packages from their `dist`. Without a build, app
  generation fails with `Cannot find module '…/create-strapi-app/dist/index.js'`. With a stale
  build, the suites run against the old code. CI builds before these jobs.
- **Generated apps** live in `test-apps/next/<name>` (git-ignored). They have no dependency
  installed: `@strapi/*` resolves from the root `node_modules`. Deleting the folder is safe.
  The api and cli suites generate theirs on every run. The ui suite reuses its app and admin
  build while nothing that shapes them changed (`prepareApp`, see
  [The app](ui/README.md#the-app)).
- **Ports**: from `TESTS_PORT_BASE` (default 8600), with one range per suite (ui `+0`, api `+20`,
  cli `+40`), so suites can run side by side.
- **Database**: SQLite by default. `TESTS_DATABASE=postgres` or `mysql` runs the api and cli
  suites on a database server instead, with `TESTS_DATABASE_HOST`, `_PORT`, `_USER` and
  `_PASSWORD` (defaults match the CI services). CI runs both suites on all three. Each app gets
  its own database, named after the app and a hash of its folder so two checkouts can share a
  server, and emptied before it boots by `resetDatabase()`, not by `startServer()`: a test that
  skips it boots on the previous run's data. These `tests_*` databases stay on the server after a
  run: the next run drops and recreates them, and nothing else removes them. A `DATABASE_*`
  variable exported in your shell doesn't reach the test apps. See
  [Postgres and MySQL](#postgres-and-mysql).
- **Resets** (RFC D4): api and cli start one instance per file on an empty database. The ui
  suite snapshots its SQLite database when the worker starts, then restores it before each spec
  file (`resetScope: 'file'`, default) or each test (`test.use({ resetScope: 'test' })`). The
  reset runs before the file's `beforeAll`, and never before its `afterAll`, which sees what the
  tests wrote. Each `--repeat-each` run of a file starts on the snapshot too: Playwright gives
  each repeat its own worker, which boots its own server (about 5 s per extra repeat). The restore
  needs the snapshot's schema: tests that change it in the Content-Type Builder say so with
  `test.use({ changesSchema: true })`, and the next reset also restores the app's files and
  restarts its server (see [Tests that change the schema](./ui/README.md#tests-that-change-the-schema)).
  - **File scope** shares what a file's `beforeAll` wrote, not data between its tests: a test
    must pass alone (`--grep`, shard), and a failed test restarts the worker on a fresh snapshot.
    Write shared data in `beforeAll`, or use `test.describe.configure({ mode: 'serial' })` for
    tests that must run in order.
  - **A restore only resets the database.** Strapi keeps running, so a spec that changes one of
    these resets it itself: the login rate limits (admin and Users & Permissions,
    `POST /api/tests/rate-limit`), the fake AI calls (`DELETE /api/tests/ai/calls`), files in
    `public/uploads`, webhooks (loaded once at bootstrap), scheduled release cron jobs (synced at
    bootstrap) and the custom-order cache (which content types have custom order on). That cache
    is stale-while-revalidate: once it is 10 s old, the next read still answers from it and
    refreshes it in the background. The list is in `shared/src/db/snapshot.ts`.
- **Edition**: `STRAPI_TEST_EDITION=ce` (default) or `ee`, read by one module
  (`shared/src/edition`) for every suite. `ee` needs `STRAPI_LICENSE`; without it, or when
  Strapi rejects the license and boots as CE, the run fails instead of testing CE. A CE run
  removes any license from the app env. See [Edition](#edition).
- **Windows** is not supported yet: stopping a server signals its process group.

## Type checks

`types/` checks what an application sees of the published types. It boots no app: each check
compiles programs against the built packages with the TypeScript compiler API, so build first.
Each check is a script of the `@strapi/tests-types` workspace; the root `test:types:*` scripts run
it, and CI runs them in the `typescript` job.

| Folder                  | Checks                                                                                                                                                                                                      | Run                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `registries/`           | The registered contracts, from consumer programs in three module resolutions: plain fixtures (`consumer.test.cjs`) and program shapes (`program-shape.test.cjs`).                                           | `yarn test:types:registries`              |
| `contract-any/`         | No new `any` in the registered contracts, against `known-any.json` (`check.cjs`).                                                                                                                           | `yarn test:types:contract-any`            |
| `strict-off-parity/`    | With strict types off, the exported `any`s, the exported types (additions pass) and type generation match the merge base's, and the parity fixtures compile against it, without an application (`run.cjs`). | `yarn test:types:strict-off --build-base` |
| `examples/strict-types` | The strict types example application: its type generation, then `tsc` (`test:example`, the example's `test:ts`).                                                                                            | `yarn test:types:example`                 |

`yarn test:ts` runs `registries/`, the example and `contract-any/`, as `yarn workspace
@strapi/tests-types test` does. Lint: `yarn nx run @strapi/tests-types:lint`.

## Postgres and MySQL

`docker-compose.dev.yml` at the repo root starts both servers with the default `TESTS_DATABASE_*`
settings (Postgres user `strapi` on 5432, MySQL `root` on 3306, password `strapi`):

```bash
docker-compose -f docker-compose.dev.yml up -d postgres   # or mysql
TESTS_DATABASE=postgres yarn nx run @strapi/tests-api:test
```

The ui suite always runs on SQLite: its resets are SQLite snapshots.

## Set up an app

Write the schema and config before boot, seed, then boot once. No step restarts Strapi.

```ts
const app = await generateApp({ name: `api-articles-${worker}` });
await resetDatabase(app, database);

// Scaffolders: files in the app, synced by Strapi on boot.
scaffoldContentType(app, {
  singularName: 'article',
  draftAndPublish: true,
  attributes: { title: { type: 'string' } },
});
scaffoldComponent(app, { uid: 'shared.seo', attributes: { title: { type: 'string' } } });
scaffoldConfig(app, 'features', { future: { experimental_firstPublishedAt: true } }); // read at boot
scaffoldPlugin(app, 'users-permissions', { config: { jwt: { expiresIn: '1h' } } });

// Seeders, before boot: one Strapi load for the whole plan (about 2.5 s).
const { apiTokens } = await seedApp(
  app,
  {
    adminUsers: [{ email, password, firstname, lastname, roles: ['strapi-editor'] }],
    entries: [{ uid: 'api::article.article', data: { title: 'Hello' }, status: 'published' }],
    apiTokens: [{ name: 'full', type: 'full-access' }],
  },
  { database }
);

const server = await startServer(app, { port, database });

// Seeders, in the running server: data a test adds on top, without a restart.
await seed(server, { entries: [{ uid: 'api::article.article', data: { title: 'Live' } }] });
```

A seed plan (`SeedPlan`) is JSON: locales, admin roles and users, end users, media, review
workflows (EE), entries and API tokens (content API and admin). The test plugin runs it in that
order, so `seedApp` and `seed` behave the same. A review workflow the instance has, by name (the
`Default` one an EE app creates), gets the plan's content types; another name creates one with
its stages. Media and entries can have a `ref`, a name unique in the plan, and
entry data points to them with `{ $ref: '<name>' }` (the file id, or the entry's documentId):

```ts
await seed(server, {
  media: [{ file: '/abs/path/ted.jpeg', ref: 'ted-photo' }],
  entries: [
    {
      uid: 'api::author.author',
      data: { name: 'Ted', profile: { $ref: 'ted-photo' } },
      ref: 'ted',
    },
    { uid: 'api::article.article', data: { title: 'Hello', authors: [{ $ref: 'ted' }] } },
  ],
});
```

Examples: `api/tests/seed/` and `api/tests/scenarios/settings-spike`.

## Edition

Features and future flags are read from the running instance (`getInstanceFeatures(server)`),
never from env vars. A test that needs one the instance doesn't have **fails**, it doesn't skip.

- **ui (Playwright):** tag EE-only tests `@ee`; CE runs leave them out. EE runs replay the
  `@ee` and `@smoke` tests only. Declare requirements with
  `test.use({ requires: { ee: ['cms-content-releases'], future: ['someFlag'] } })`, and read
  the instance with the `features` fixture. When one is missing, a block with a `beforeAll`
  fails its first test and Playwright reports the others as "did not run".
- **api and cli (Vitest):** `describeEE()` and `describeIfFeature()` from
  `@strapi/tests-shared/vitest` run only in EE runs, and `describeIfFeature()` fails when the
  feature is missing. `requireFeatures(features, { future: [...] })` checks future flags.

Set future flags with `scaffoldConfig(app, 'features', { future: { someFlag: true } })`.

`STRAPI_TEST_EDITION` selects the edition for these suites. CI runs them in CE, and in EE where
the license secret is available. Run EE locally with
`STRAPI_TEST_EDITION=ee STRAPI_LICENSE=…`. The ui suite's EE jobs check the license offline (see
[License](./ui/README.md#license) in the ui README).
