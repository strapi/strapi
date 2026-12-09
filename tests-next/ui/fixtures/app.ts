import { stripVTControlCharacters } from 'node:util';

import { test as playwrightTest, type TestInfo } from '@playwright/test';
import { extendPiwiFixtures } from '@piwitests/reporter';

import {
  SQLITE,
  SUITE_PORT_RANGE,
  appPaths,
  appPort,
  cloneApp,
  getInstanceFeatures,
  requireFeatures,
  resetDatabase,
  restoreApp,
  restoreDatabase,
  snapshotDatabase,
  startServer,
  writeProbe,
  type App,
  type InstanceFeatures,
  type Requirements,
  type Server,
  type ServerMode,
} from '@strapi/tests-shared';

import { prepareAppVariant, variantAppName, type AppVariant } from '../setup/app-variants';
import { ROLES, loginRoles, storageStatePath, type Role } from './auth';

/**
 * The Piwi reporter alone tracks flaky tests (playwright.config.ts). Its capture fixtures wrap
 * every page, locator and request, which slows each test, so they are a separate opt-in:
 * PIWI_FIXTURES=true, and only when the reporter is active too. Same rule as the legacy
 * tests/fixtures.ts.
 */
const piwiFixtures =
  Boolean(process.env.PIWI_DASHBOARD_URL) && process.env.PIWI_FIXTURES?.toLowerCase() === 'true';

const base: typeof playwrightTest = piwiFixtures
  ? extendPiwiFixtures(playwrightTest)
  : playwrightTest;

/**
 * The template app, generated, built and scaffolded once per run by setup/global-setup.ts. No
 * server runs on it: each worker runs its own copy (`workerAppName`).
 */
export const UI_APP_NAME = 'ui';

/**
 * The app of a worker: a copy of the template (`ui-0`, `ui-1`…), with its own SQLite database,
 * snapshot and uploads. Named after `parallelIndex`, which stays in [0, workers): a worker
 * restarted after a failure reuses its slot's copy and port.
 */
export const workerAppName = (parallelIndex: number, variant?: AppVariant | null) =>
  `${variant ? variantAppName(UI_APP_NAME, variant) : UI_APP_NAME}-${parallelIndex}`;

/**
 * When the database goes back to the worker's snapshot (RFC D4):
 * - `file` (default): before the first `beforeAll` or test of each spec file, so a file's tests
 *   share what its `beforeAll` wrote but never see another file's data. Don't make a test depend
 *   on what an earlier test of the file wrote: it breaks when the test runs alone (`--grep`,
 *   shard), and a failed test restarts the worker, so the next test starts on a fresh snapshot.
 *   Write shared data in `beforeAll`, or use `test.describe.configure({ mode: 'serial' })` for
 *   tests that must run in order;
 * - `test`: before every test (and before `beforeAll`), so data a `beforeAll` writes is gone
 *   by the first test. Not before `afterAll`, which sees what the last test wrote.
 * Override it per file with `test.use({ resetScope: 'test' })`.
 */
export type ResetScope = 'file' | 'test';

export interface AppOptions {
  /** How the Strapi server runs. Set per Playwright project. */
  serverMode: ServerMode;
  /**
   * Run the spec file on another app than the default one (`setup/app-variants.ts`), for example
   * `test.use({ appVariant: 'legacy-media-library' })`, at the top of the file. A worker option:
   * Playwright runs the file in a worker of its own, which copies the variant's app, and the
   * next file without it in a worker on the default app. Default `null`.
   */
  appVariant: AppVariant | null;
}

export interface ResetOptions {
  resetScope: ResetScope;
  /**
   * EE features and future flags the tests need, for example
   * `test.use({ requires: { ee: ['cms-content-releases'] } })`. When the instance lacks one, the
   * check fails before the block's `beforeAll` runs and the run is red, never skipped. Without a
   * `beforeAll`, each test fails. With one, Playwright fails the first test and reports the
   * others as "did not run". Tag EE-only tests `@ee` so CE runs leave them out.
   */
  requires: Requirements;
  /**
   * The tests change the schema: they save in the Content-Type Builder, which writes files under
   * the app's `src` and restarts the server. `test.use({ changesSchema: true })`, in the file or
   * a `describe`. At the next reset (`resetScope`) after them, the worker's app goes back to the
   * template: its `src`, its database file from the snapshot, and its server, started again on
   * the same port (`restoreApp`). Default `false`: the restart costs about 1.5 s, and only the
   * tests that ask for it pay it.
   */
  changesSchema: boolean;
}

export interface AuthOptions {
  /**
   * The admin role the page starts logged in as (`fixtures/auth.ts`), through its storage state:
   * `test.use({ role: 'editor' })`. Default: `'admin'` (Super Admin). `null` starts logged out,
   * for the tests of the login page itself.
   */
  role: Role | null;
}

export interface AppWorkerFixtures {
  /** The app the worker's app is a copy of: the ui app, or the one of `appVariant`. */
  appTemplate: App;
  /** The Strapi server of this worker, started once per worker. */
  server: Server;
  /**
   * The spec file whose data is in the database, so file scope knows when to reset, and how many
   * restores ran in this worker, so the seeding fixtures know when what they seeded is gone.
   * `schemaChanged`: a test or hook with `changesSchema` ran since the app was last restored.
   */
  databaseOwner: { file?: string; restores: number; schemaChanged?: boolean };
  /** Edition, EE features and future flags of the worker's instance. */
  features: InstanceFeatures;
  /** The storage state file of each role, saved by `server` (see fixtures/auth.ts). */
  storageStates: Record<Role, string>;
}

export interface ResetFixtures {
  /** Restores the app after a test or hook that changed the schema (`changesSchema`). Automatic. */
  schemaRestore: void;
  /** Restores the snapshot before a test or hook, following `resetScope`. Automatic. */
  databaseReset: void;
  /** Fails the test, and its hooks, when the instance lacks one of `requires`. Automatic. */
  requirementsCheck: void;
  /** Attaches what the server printed during a failed test as `server.log`. Automatic. */
  serverLogOnFailure: void;
}

/**
 * The hook the fixture is set up for (`beforeAll`, `afterAll`…), or undefined for a test.
 * Playwright doesn't expose it: this reads the same internal method its own fixtures use.
 * `reset-test-scope.ui-test.ts` fails if it stops working.
 */
export const currentHookType = (testInfo: TestInfo) =>
  (testInfo as TestInfo & { _currentHookType?: () => string | undefined })._currentHookType?.();

export const test = base.extend<
  ResetOptions & ResetFixtures & AuthOptions,
  AppOptions & AppWorkerFixtures
>({
  serverMode: ['develop', { scope: 'worker', option: true }],
  appVariant: [null, { scope: 'worker', option: true }],
  resetScope: ['file', { option: true }],
  requires: [{}, { option: true }],
  changesSchema: [false, { option: true }],
  role: ['admin', { option: true }],

  appTemplate: [
    async ({ appVariant }, use) => {
      const template = appPaths(UI_APP_NAME);
      await use(appVariant ? await prepareAppVariant(template, appVariant) : template);
    },
    // A variant's first worker builds its admin panel (once per run at most, kept between runs).
    { scope: 'worker', timeout: 180_000 },
  ],

  server: [
    async ({ serverMode, appVariant, appTemplate }, use, workerInfo) => {
      // playwright.config.ts caps the default; this catches a larger --workers.
      if (workerInfo.config.workers > SUITE_PORT_RANGE) {
        throw new Error(
          `The ui suite runs at most ${SUITE_PORT_RANGE} workers, one port each (got --workers=${workerInfo.config.workers}).`
        );
      }

      // One app per worker: a server on its own SQLite file, snapshot and uploads.
      const app = cloneApp(appTemplate, workerAppName(workerInfo.parallelIndex, appVariant));
      // A worker restarted after a failure must not start on the previous worker's data.
      await resetDatabase(app, SQLITE);
      const server = await startServer(app, {
        mode: serverMode,
        // parallelIndex stays in [0, workers): workerIndex goes up each time a worker restarts
        // after a failure, which would walk the port out of the ui range.
        port: appPort('ui', workerInfo.parallelIndex),
        requireAdmin: true,
        // Snapshots are SQLite only, whatever TESTS_DATABASE says.
        database: SQLITE,
      });
      // The role users and their admin sessions come before the snapshot, so every reset keeps
      // them and the saved storage states stay valid. Seeding (CMS-1947) goes here too.
      await loginRoles(server, workerInfo);
      // The state every reset goes back to.
      await snapshotDatabase(server);
      // The probe row is not in the snapshot: the live database starts one row off it, so even
      // the first spec file of a worker starts with a real restore, and a reset spec run on its
      // own (single file, --grep, shard) fails when the restore does nothing.
      await writeProbe(server);

      await use(server);

      await server.stop();
    },
    { scope: 'worker', timeout: 180_000 },
  ],

  async baseURL({ server }, use) {
    await use(server.url);
  },

  storageStates: [
    async ({ server }, use, workerInfo) => {
      const states = {} as Record<Role, string>;
      for (const role of ROLES) {
        states[role] = storageStatePath(workerInfo, server, role);
      }
      await use(states);
    },
    { scope: 'worker' },
  ],

  // A role's storage state, or a logged-out page for `role: null`.
  async storageState({ role, storageStates }, use) {
    await use(role === null ? undefined : storageStates[role]);
  },

  databaseOwner: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await use({ restores: 0 });
    },
    { scope: 'worker' },
  ],

  features: [
    async ({ server }, use) => {
      await use(await getInstanceFeatures(server));
    },
    { scope: 'worker' },
  ],

  requirementsCheck: [
    async ({ features, requires }, use) => {
      requireFeatures(features, requires);
      await use();
    },
    // Also before `beforeAll` and `afterAll` hooks, like `databaseReset`: a `beforeAll` that
    // writes data for a feature must not run on an instance without it.
    { auto: 'all-hooks-included' as unknown as true },
  ],

  serverLogOnFailure: [
    async ({ server }, use, testInfo) => {
      const mark = server.logMark();
      await use();
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('server.log', {
          // Without the color codes of the terminal: the report shows them as text.
          body:
            stripVTControlCharacters(server.logs(mark)) ||
            '(the server printed nothing during this test)',
          contentType: 'text/plain',
        });
      }
    },
    // Set up for the test and its beforeEach/afterEach: the lines from the start of the first.
    { auto: true },
  ],

  schemaRestore: [
    async ({ server, appTemplate, resetScope, changesSchema, databaseOwner }, use, testInfo) => {
      // At the reset points of databaseReset, which runs after this fixture (it depends on it).
      const newFile = databaseOwner.file !== testInfo.file;
      const reset = newFile || (resetScope === 'test' && currentHookType(testInfo) !== 'afterAll');
      if (databaseOwner.schemaChanged && reset) {
        await restoreApp(server, appTemplate);
        databaseOwner.schemaChanged = false;
      }
      if (changesSchema && resetScope === 'test' && currentHookType(testInfo) === 'beforeAll') {
        throw new Error(
          "changesSchema with resetScope 'test': the schema a beforeAll changes is restored before the first test. Change it in beforeEach or the test, or use the 'file' scope."
        );
      }
      // Before the test or hook runs: one that fails halfway may have changed the schema already.
      if (changesSchema) {
        databaseOwner.schemaChanged = true;
      }

      await use();
    },
    // Like databaseReset, also before hooks: a `beforeAll` can change the schema. The restore
    // stops and boots the server: it gets its own time, out of the next test's timeout.
    { auto: 'all-hooks-included' as unknown as true, timeout: 60_000 },
  ],

  databaseReset: [
    // `schemaRestore` runs first: after a schema change, the restore below needs the template's
    // tables back. Playwright reads the parameter names, so it can't be renamed to `_`.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async ({ server, resetScope, databaseOwner, schemaRestore }, use, testInfo) => {
      // Each `--repeat-each` run of a file also starts here as a new file: Playwright runs each
      // repeat index in its own worker, so `databaseOwner` starts empty. Two repeats can't share a
      // worker (the worker loads the tests of one repeat index only). `reset-repeat.ui-test.ts`
      // checks it.
      const newFile = databaseOwner.file !== testInfo.file;
      if (newFile || (resetScope === 'test' && currentHookType(testInfo) !== 'afterAll')) {
        await restoreDatabase(server);
        databaseOwner.restores += 1;
      }
      databaseOwner.file = testInfo.file;

      await use();
    },
    // Also before `beforeAll` and `afterAll` hooks: with `auto: true`, Playwright sets the
    // fixture up for tests only, so a file's reset would run after its `beforeAll` and wipe what
    // it wrote. Playwright's own fixtures use this value; its types only declare a boolean.
    { auto: 'all-hooks-included' as unknown as true },
  ],
});

export { expect } from '@playwright/test';
