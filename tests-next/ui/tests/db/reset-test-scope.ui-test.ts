import { writeProbe } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';

test.use({ resetScope: 'test' });

// Before this file, the database holds what the previous file of the worker left, or the
// worker's probe when this file is the first one the worker runs (see reset-file-scope-2 for
// when the `beforeAll` check proves the file reset). `beforeAll` writes the probe, so each test,
// even alone, only gets an empty probe when a restore ran right before it.

test.beforeAll(async ({ server }) => {
  // The file reset ran before it. The nested describe below checks the test-scope reset before a
  // hook, which this one can't tell apart.
  expect(await writeProbe(server)).toBe(true);
});

// No restore before afterAll: it sees what the last test wrote.
test.afterAll(async ({ server }) => {
  expect(await writeProbe(server)).toBe(false);
});

test('with test scope, a test starts on the snapshot', async ({ server }) => {
  expect(await writeProbe(server)).toBe(true);
});

test('with test scope, the next test starts on the snapshot too', async ({ server }) => {
  expect(await writeProbe(server)).toBe(true);
});

test.describe('a nested describe', () => {
  let createdInBeforeAll: boolean | undefined;

  // Runs after the file's `beforeAll` (and, in a full run, after the tests above), which leave
  // the probe in the database. Same file, so only the test-scope reset can remove it.
  test.beforeAll(async ({ server }) => {
    createdInBeforeAll = await writeProbe(server);
  });

  test('with test scope, a restore also runs before a beforeAll hook', async ({ server }) => {
    expect(createdInBeforeAll).toBe(true);
    // And before the test: what beforeAll wrote is gone.
    expect(await writeProbe(server)).toBe(true);
  });
});
