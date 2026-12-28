import { runScheduledRelease } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';

import { adminApi, createRelease } from './release-api';

// The test plugin's route that runs a release's scheduled job now (test-plugin/lib/scheduled-release.js).
// A scheduled run of a release itself is tested in releases-page.ui-test.ts.
test.describe('Running a scheduled release from a test', { tag: '@ee' }, () => {
  test.use({ requires: { ee: ['cms-content-releases'] } });

  test('fails clearly for a release that does not exist', async ({ server }) => {
    await expect(runScheduledRelease(server, 999_999)).rejects.toThrow(
      'No scheduled job for release 999999: no such release'
    );
  });

  test('fails clearly for a release that is not scheduled', async ({
    page,
    storageStates,
    server,
  }) => {
    const releaseId = await createRelease(
      adminApi(page, storageStates),
      'Not scheduled',
      'allow_partial'
    );

    await expect(runScheduledRelease(server, releaseId)).rejects.toThrow(
      `No scheduled job for release ${releaseId}: it is not scheduled`
    );
  });
});
