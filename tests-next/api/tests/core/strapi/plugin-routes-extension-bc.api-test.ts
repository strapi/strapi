// The Strapi server is what this file tests: it is read in the server (server/plugin-routes-extension-bc.js).
import path from 'node:path';
import fs from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

const writeFileSafe = async (filePath: string, contents: string) => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, contents);
};

const pluginExtensionSource = `
    module.exports = (plugin) => {
      plugin.routes["content-api"].routes = plugin.routes["content-api"].routes.map((route) => {
        return route;
      });

      return plugin;
    };
`;

describe('Plugin route extension backward compatibility', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'plugin-routes-extension-bc',
      async scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/plugin-routes-extension-bc.js'));

        const upExtPath = path.join(app.dir, 'src/extensions/users-permissions/strapi-server.js');
        const i18nExtPath = path.join(app.dir, 'src/extensions/i18n/strapi-server.js');

        await Promise.all([
          writeFileSafe(upExtPath, pluginExtensionSource),
          writeFileSafe(i18nExtPath, pluginExtensionSource),
        ]);
      },
    });
  });

  afterAll(stopAllServers);

  test('server starts when plugins mutate content-api routes', async () => {
    const { server } = await runInServer<{ server?: { httpServer: { listening: boolean } } }>(
      ctx.server,
      'plugin-routes-extension-bc',
      'server'
    );

    expect(server).toBeDefined();
    expect(server?.httpServer.listening).toBe(true);
  });
});
