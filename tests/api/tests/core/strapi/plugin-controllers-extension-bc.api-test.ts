// The Strapi server is what this file tests: the extension below is read when the server boots.
import path from 'node:path';
import fs from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, userLogin, type TestApp } from '../../helpers';

// Read, wrap, replace and add users-permissions controller actions, as documented extensions do.
const pluginExtensionSource = `
    module.exports = (plugin) => {
      const stockMe = plugin.controllers.user.me;

      plugin.controllers.user.me = async (ctx) => {
        await stockMe(ctx);
        ctx.body = { ...ctx.body, extended: true };
      };

      plugin.controllers.user.find = async (ctx) => {
        ctx.body = { replaced: true };
      };

      plugin.controllers.user.ping = async (ctx) => {
        ctx.body = { pong: true };
      };

      plugin.routes['content-api'].routes.push(
        { method: 'GET', path: '/users-ping', handler: 'user.ping', config: { auth: false, prefix: '' } },
        { method: 'GET', path: '/users-find', handler: 'user.find', config: { auth: false, prefix: '' } }
      );

      return plugin;
    };
`;

const extensionUser = {
  username: 'extension-user',
  email: 'extension-user@strapi.io',
  password: 'Test1234',
};

describe('Plugin controller extension backward compatibility', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'plugin-controllers-extension-bc',
      async scaffold(app) {
        const extensionPath = path.join(
          app.dir,
          'src/extensions/users-permissions/strapi-server.js'
        );

        await fs.mkdir(path.dirname(extensionPath), { recursive: true });
        await fs.writeFile(extensionPath, pluginExtensionSource);
      },
      seed: { users: [extensionUser] },
    });
  });

  afterAll(stopAllServers);

  test('serves an action added by an extension', async () => {
    const res = await createContentAPIClient(ctx.server).get('/users-ping');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pong: true });
  });

  test('serves an action replaced by an extension', async () => {
    const res = await createContentAPIClient(ctx.server).get('/users-find');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ replaced: true });
  });

  test('serves an extension that wraps the stock action', async () => {
    const { jwt } = await userLogin(ctx.server, {
      identifier: extensionUser.email,
      password: extensionUser.password,
    });

    const res = await createContentAPIClient(ctx.server, { token: jwt }).get('/users/me');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ username: 'extension-user', extended: true });
  });
});
