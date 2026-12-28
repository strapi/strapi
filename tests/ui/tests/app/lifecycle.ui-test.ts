import fs from 'node:fs';
import path from 'node:path';

import { appPaths, appPort } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';
import { UI_APP_NAME, workerAppName } from '../../fixtures/app';
import { CONTENT_TYPES } from '../../setup/schema';

test('runs on its own copy of the app, on its own port', ({ server }, testInfo) => {
  expect(server.app.name).toBe(workerAppName(testInfo.parallelIndex));
  expect(server.app.dir).not.toBe(appPaths(UI_APP_NAME).dir);
  expect(server.port).toBe(appPort('ui', testInfo.parallelIndex));
});

test('has the content types of setup/schema.ts only', ({ server }) => {
  // Ignore dotfiles such as the .gitkeep create-strapi-app leaves.
  expect(
    fs.readdirSync(path.join(server.app.dir, 'src', 'api')).filter((name) => !name.startsWith('.'))
  ).toEqual(CONTENT_TYPES.map(({ singularName }) => singularName).sort());
});

test('serves the prebuilt admin panel', async ({ server }) => {
  // startServer already waited for /_health.
  const admin = await fetch(`${server.url}/admin`);
  expect(admin.status).toBe(200);
  expect(await admin.text()).toContain('<div id="strapi">');
});
