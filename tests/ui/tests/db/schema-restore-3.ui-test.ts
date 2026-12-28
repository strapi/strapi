import { writeProbe } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';
import { expectTemplateApp } from './schema-restore';

// Files run in any worker: this check proves the restore when this file runs after
// schema-restore-2 in the same worker, as with `--workers=1` (the files of tests/db run in
// order). It never needs `changesSchema` itself: the file that changed the schema asked for it.

test('a new file starts on the template app, after a file that changed the schema', async ({
  server,
  storageStates,
}) => {
  await expectTemplateApp(server, storageStates.admin);
  expect(await writeProbe(server)).toBe(true);
});
