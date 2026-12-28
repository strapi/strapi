import { writeProbe } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';

// Run it with `--repeat-each=2`: each run of a file must start on the snapshot, not on what the
// previous run wrote. Playwright runs each repeat in its own worker (fixtures/app.ts,
// `databaseReset`), so the reset comes from the new worker's first restore.
//
// The file changes shared state, like a test that deletes a seeded role. Before a run, the
// database holds the previous run's probe, or the worker's (written after the snapshot). Only a
// restore before the run's `beforeAll` removes it.

test.beforeAll(async ({ server }) => {
  expect(await writeProbe(server)).toBe(true);
});

test('each --repeat-each run of a file starts on the snapshot', async ({ server }) => {
  // What this run's beforeAll wrote is still there.
  expect(await writeProbe(server)).toBe(false);
});
