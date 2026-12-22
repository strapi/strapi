import { appPort } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';
import { workerAppName } from '../../fixtures/app';
import { adminBuild } from './app-variant';

// A worker option: this file runs in a worker of its own, on a copy of the variant's app.
// app-variant-2 checks that the next file gets the default app back.
test.use({ appVariant: 'legacy-media-library' });

test('runs on a copy of the variant app, on the slot port', ({ server }, testInfo) => {
  expect(server.app.name).toBe(workerAppName(testInfo.parallelIndex, 'legacy-media-library'));
  expect(server.port).toBe(appPort('ui', testInfo.parallelIndex));
});

test('serves the admin panel built with the variant config', async ({ page }) => {
  expect(await adminBuild(page)).toEqual({ legacyMediaLibrary: true });
});
