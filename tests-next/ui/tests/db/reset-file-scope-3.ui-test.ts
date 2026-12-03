import { writeProbe } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';

// Before this file, the database holds what the previous file of the worker left, or the
// worker's probe when this file is the first one the worker runs. Like reset-file-scope-2, the
// check proves the restore when the probe is there: the first file of a worker, or a file after
// one that writes it (with `--workers=1`, reset-file-scope-2). The file reset must run before
// this `beforeAll`, not between it and the first test.

let createdInBeforeAll: boolean | undefined;

test.beforeAll(async ({ server }) => {
  createdInBeforeAll = await writeProbe(server);
});

test('a file reset runs before beforeAll and keeps what it wrote', async ({ server }) => {
  // The probe was gone when beforeAll ran.
  expect(createdInBeforeAll).toBe(true);
  // What beforeAll wrote is still there.
  expect(await writeProbe(server)).toBe(false);
});
