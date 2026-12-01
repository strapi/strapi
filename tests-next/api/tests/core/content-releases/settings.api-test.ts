import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { queryDb, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

/** `Settings` of `@strapi/content-releases` (`shared/contracts/settings`), which it doesn't export. */
interface Settings {
  defaultTimezone: string | null | undefined;
}

/** Where the settings service stores them: `strapi.store({ type: 'core', name: 'content-releases' })`. */
const SETTINGS_STORE_KEY = 'core_content-releases_settings';

const users = {
  unauthorized: {
    email: 'pepe.frog@test.com',
    firstname: 'Pepe',
    lastname: 'Frog',
    password: 'Testing123!',
    roles: ['no-auth'],
  },
  reader: {
    email: 'alice.foo@test.com',
    firstname: 'Alice',
    lastname: 'Foo',
    password: 'Testing123!',
    roles: ['reader'],
  },
  editor: {
    email: 'bob.bar@test.com',
    firstname: 'Bob',
    lastname: 'Bar',
    password: 'Testing123!',
    roles: ['release-editor'],
  },
};

let ctx: TestApp;
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'releases-settings',
    seed: {
      adminRoles: [
        { name: 'noAuth', code: 'no-auth', permissions: [] },
        {
          name: 'reader',
          code: 'reader',
          permissions: [
            {
              action: 'plugin::content-releases.settings.read',
              subject: null,
              conditions: [],
              properties: {},
            },
          ],
        },
        {
          // MySQL's default collation matches this to the built-in Editor role.
          name: 'release-editor',
          code: 'release-editor',
          permissions: [
            { action: 'plugin::content-releases.settings.read' },
            { action: 'plugin::content-releases.settings.update' },
          ],
        },
      ],
      adminUsers: [SUPER_ADMIN, users.unauthorized, users.reader, users.editor],
    },
  });
});

afterAll(stopAllServers);

describeIfFeature('cms-content-releases', getServer, 'Content releases settings', () => {
  let rq: Client;
  let rqUnauth: Client;
  let rqReader: Client;
  let rqEditor: Client;

  const getSettings = async (request = rq) => {
    const res = await request.get('/content-releases/settings');
    return { settings: res.body?.data, status: res.status };
  };

  const updateSettings = async (settings: Settings, request = rq) => {
    const res = await request.put('/content-releases/settings', { body: settings });
    return { settings: res.body?.data, status: res.status, error: res.body?.error };
  };

  beforeAll(async () => {
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    rqUnauth = await createAdminClient(ctx.server, users.unauthorized);
    rqReader = await createAdminClient(ctx.server, users.reader);
    rqEditor = await createAdminClient(ctx.server, users.editor);
  });

  beforeEach(async () => {
    // Reset settings
    await queryDb(ctx.server, 'strapi::core-store', 'deleteMany', {
      where: { key: SETTINGS_STORE_KEY },
    });
  });

  describe('Find settings', () => {
    test('Find settings when there is none set', async () => {
      const { status, settings } = await getSettings();

      // Settings should be the default ones
      expect(status).toBe(200);
      expect(settings).toEqual({ defaultTimezone: null });
    });

    test('Find settings', async () => {
      // Set settings
      await updateSettings({ defaultTimezone: 'Europe/Paris' });

      const { status, settings } = await getSettings();

      // Settings should be the default ones
      expect(status).toBe(200);
      expect(settings).toEqual({ defaultTimezone: 'Europe/Paris' });
    });
  });

  describe('Update settings', () => {
    test('Can update settings', async () => {
      // Set settings
      const { status, settings } = await updateSettings({ defaultTimezone: 'Europe/Paris' });

      // Returned settings should be the updated ones
      expect(status).toBe(200);
      expect(settings).toEqual({ defaultTimezone: 'Europe/Paris' });
    });

    test('Can update timezone to null', async () => {
      // Set settings
      await updateSettings({ defaultTimezone: 'Europe/Paris' });
      const { status, settings } = await updateSettings({ defaultTimezone: null });

      // Returned settings should be the updated ones
      expect(status).toBe(200);
      expect(settings).toEqual({ defaultTimezone: null });
    });

    test('Update settings with invalid data should throw', async () => {
      const { status } = await updateSettings({
        // @ts-expect-error - Invalid data
        other: 'value',
      });

      // Should throw a validation error
      expect(status).toBe(400);
    });
  });

  describe('Permissions', () => {
    test('Unauthorized user cannot read settings', async () => {
      const { status } = await getSettings(rqUnauth);

      expect(status).toBe(403);
    });

    test('Unauthorized user cannot update settings', async () => {
      const { status } = await updateSettings({ defaultTimezone: 'Europe/Paris' }, rqUnauth);

      expect(status).toBe(403);
    });

    test('Reader can read settings', async () => {
      const { status } = await getSettings(rqReader);

      expect(status).toBe(200);
    });

    test('Reader cannot update settings', async () => {
      const { status } = await updateSettings({ defaultTimezone: 'Europe/Paris' }, rqReader);

      expect(status).toBe(403);
    });

    test('Editor can read settings', async () => {
      const { status } = await getSettings(rqEditor);

      expect(status).toBe(200);
    });

    test('Editor can update settings', async () => {
      const { status } = await updateSettings({ defaultTimezone: 'Europe/Paris' }, rqEditor);

      expect(status).toBe(200);
    });
  });
});
