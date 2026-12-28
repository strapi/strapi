import { expect, test } from '../../fixtures';
import { workerAppName } from '../../fixtures/app';
import { adminBuild } from './app-variant';

// Runs after app-variant-1 with --workers=1: the file without `appVariant` gets the default app.
test('the next file runs on the default app', async ({ page, server }, testInfo) => {
  expect(server.app.name).toBe(workerAppName(testInfo.parallelIndex));
  expect(await adminBuild(page)).toEqual({ legacyMediaLibrary: false });
});
