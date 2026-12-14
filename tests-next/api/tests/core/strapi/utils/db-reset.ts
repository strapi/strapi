import path from 'node:path';

import { afterEach, beforeEach, test, type TestAPI } from 'vitest';
import { runInServer, scaffoldServerScript, type App, type Server } from '@strapi/tests-shared';

/**
 * What a test writes, undone after it: the `testInTransaction` and `setupDatabaseReset` of the
 * old suite. Scaffold the server script with `scaffoldDatabaseReset(app)` in `setupApp`.
 */

const SCRIPT = 'db-reset';

export const scaffoldDatabaseReset = (app: App) =>
  scaffoldServerScript(app, path.join(__dirname, '../server/db-reset.js'), SCRIPT);

const capture = (server: Server) => runInServer(server, SCRIPT, 'capture');
const restore = (server: Server) => runInServer(server, SCRIPT, 'restore');

type TestFn = () => Promise<void> | void;

type TestInTransaction = ((name: string, fn: TestFn, timeout?: number) => void) &
  Pick<TestAPI, 'skip' | 'todo' | 'each'>;

/**
 * `testInTransaction(name, fn)`: a test whose database writes are undone after it, whether it
 * passes or fails. Like the old helper, `.each` runs plain tests, without the reset.
 */
export const createTestInTransaction = (getServer: () => Server): TestInTransaction =>
  Object.assign(
    (name: string, fn: TestFn, timeout?: number) =>
      test(
        name,
        async () => {
          await capture(getServer());
          try {
            await fn();
          } finally {
            await restore(getServer());
          }
        },
        timeout
      ),
    { skip: test.skip, todo: test.todo, each: test.each.bind(test) }
  );

/** Every test of the block starts on the database as it was before it: `setupDatabaseReset()`. */
export const setupDatabaseReset = (getServer: () => Server) => {
  beforeEach(async () => {
    await capture(getServer());
  });
  afterEach(async () => {
    await restore(getServer());
  });
};
