import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

/** What the steps of the spaces plugin saw in the server (`server/release-form-extensions.js`) */
interface PluginCalls {
  validatedIds: Array<number | null>;
  copyOfIds: Array<number | null>;
  afterSave: Array<{ entityId: number; values: { space: string } | null }>;
}

/**
 * Plugins send their own values with the release form, under `plugins.<pluginId>`, through
 * `admin::form-extensions`, as with the role, user and API token forms.
 */
let ctx: TestApp;
let rq: Client;

const run = (action: string) => runInServer(ctx.server, 'release-form-extensions', action);
const pluginCalls = () => runInServer<PluginCalls>(ctx.server, 'release-form-extensions', 'calls');
const countReleases = () =>
  queryDb(ctx.server, 'plugin::content-releases.release', 'count', {}) as Promise<number>;

let counter = 0;
const newRelease = (extra: Record<string, unknown> = {}) => {
  counter += 1;

  return { name: `Release ${counter}`, scheduledAt: null, timezone: null, ...extra };
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'release-form-extensions',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/release-form-extensions.js'));
    },
  });
  rq = await createAdminClient(ctx.server, SUPER_ADMIN);
});

afterAll(stopAllServers);

describeIfFeature(
  'cms-content-releases',
  () => ctx?.server,
  'Release form extensions (api)',
  () => {
    test('without a plugin, accepts no plugin values and refuses any other', async () => {
      expect(
        (await rq.post('/content-releases', { body: newRelease({ plugins: {} }) })).status
      ).toBe(201);
      expect(
        (await rq.post('/content-releases', { body: newRelease({ plugins: null }) })).status
      ).toBe(201);

      const refused = await rq.post('/content-releases', {
        body: newRelease({ plugins: { spaces: { space: 'fr' } } }),
      });

      expect(refused.status).toBe(400);
      expect(refused.body.error.details.errors[0].path).toEqual(['plugins', 'spaces']);
    });

    describe('with a plugin', () => {
      beforeAll(async () => {
        await run('register');
      });

      beforeEach(async () => {
        await run('reset');
      });

      test('creates a release and hands the plugin its value and the new id', async () => {
        const res = await rq.post('/content-releases', {
          body: newRelease({ plugins: { spaces: { space: 'fr' } } }),
        });

        expect(res.status).toBe(201);
        expect(res.body.data).not.toHaveProperty('plugins');
        expect((await pluginCalls()).afterSave).toEqual([
          { entityId: res.body.data.id, values: { space: 'fr' } },
        ]);
      });

      test('refuses a value the plugin refuses, on its field, and creates nothing', async () => {
        const before = await countReleases();
        const res = await rq.post('/content-releases', {
          body: newRelease({ plugins: { spaces: { space: 'forbidden' } } }),
        });

        expect(res.status).toBe(400);
        expect(res.body.error.details.errors[0].path).toEqual(['plugins', 'spaces']);
        expect(await countReleases()).toBe(before);
      });

      test('refuses a key no plugin added', async () => {
        const res = await rq.post('/content-releases', {
          body: newRelease({ plugins: { other: true } }),
        });

        expect(res.status).toBe(400);
        expect(res.body.error.details.errors[0].path).toEqual(['plugins', 'other']);
      });

      test('deletes the new release when the plugin fails after the save', async () => {
        const before = await countReleases();
        const res = await rq.post('/content-releases', {
          body: newRelease({ plugins: { spaces: { space: 'fail-after' } } }),
        });

        expect(res.status).toBe(500);
        expect(await countReleases()).toBe(before);
      });

      test('updates a release with the matched id', async () => {
        const created = await rq.post('/content-releases', { body: newRelease() });
        const { id } = created.body.data;
        await run('reset');

        const res = await rq.put(`/content-releases/${id}`, {
          body: newRelease({ plugins: { spaces: { space: 'de' } } }),
        });

        expect(res.status).toBe(200);
        const calls = await pluginCalls();
        expect(calls.validatedIds).toEqual([id]);
        expect(calls.afterSave).toEqual([{ entityId: id, values: { space: 'de' } }]);
      });

      test('gives the plugin the source release of a release created from skipped entries', async () => {
        const source = await rq.post('/content-releases', { body: newRelease() });
        const { id } = source.body.data;
        await run('reset');

        // The source has no skipped entries, so core refuses it once the plugin checked it
        const res = await rq.post(`/content-releases/${id}/create-from-skipped-entries`, {
          body: newRelease({ plugins: { spaces: { space: 'de' } } }),
        });

        expect(res.status).toBe(400);
        const calls = await pluginCalls();
        expect(calls.validatedIds).toEqual([null]);
        expect(calls.copyOfIds).toEqual([id]);
      });

      test.each(['7e0', '2147483648', '999999'])(
        'answers 404 for the release %s, before the plugin runs',
        async (id) => {
          const res = await rq.put(`/content-releases/${id}`, {
            body: newRelease({ plugins: { spaces: { space: 'de' } } }),
          });

          expect(res.status).toBe(404);
          expect((await pluginCalls()).validatedIds).toEqual([]);
        }
      );
    });
  }
);
