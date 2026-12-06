import { writeProbe } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';

// Before this file, the database holds what the previous file of the worker left, or the
// worker's probe (written after the snapshot) when this file is the first one the worker runs.
// The check proves the restore when the probe is there: the first file of a worker, or a file
// after one that writes it (reset-file-scope-1 does). After a file that leaves no probe it can't
// tell, since files run in any worker. With `--workers=1` the files of tests/db run in order,
// each after one that wrote the probe.

test('a new file starts on the snapshot, without the previous file data', async ({ server }) => {
  expect(await writeProbe(server)).toBe(true);
});
