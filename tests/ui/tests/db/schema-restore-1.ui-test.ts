import { writeProbe } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';
import { PROBE_FIELD, addProbeField, catAttributes, expectTemplateApp } from './schema-restore';

// `changesSchema` with `test` scope: the test after one that changed the schema starts on the
// template app (its `src`, its database and a restarted server), in the same file and worker.
test.use({ resetScope: 'test' });

test.describe('a test that changes the schema', () => {
  test.use({ changesSchema: true });

  test('adds a field in the Content-Type Builder, which restarts the server', async ({
    page,
    server,
    storageStates,
  }) => {
    const pid = server.pid;
    await addProbeField(page);

    expect(await catAttributes(server, storageStates.admin)).toHaveProperty(PROBE_FIELD);
    // The restart replaces the develop worker; the process group leader stays.
    expect(server.pid).toBe(pid);
    expect(await writeProbe(server)).toBe(true);
  });
});

test('the next test starts on the template app and the snapshot', async ({
  server,
  storageStates,
}) => {
  await expectTemplateApp(server, storageStates.admin);
  // The probe the test above wrote is gone with the rest of its data.
  expect(await writeProbe(server)).toBe(true);
});
