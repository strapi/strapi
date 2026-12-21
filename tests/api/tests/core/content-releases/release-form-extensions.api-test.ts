import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';
import type { UID } from '@strapi/types';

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
const articleUID: UID.ContentType = 'api::release-ext-article.release-ext-article';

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
      scaffoldContentType(app, {
        singularName: 'release-ext-article',
        pluralName: 'release-ext-articles',
        displayName: 'Release Ext Article',
        draftAndPublish: true,
        attributes: { title: { type: 'string' } },
      });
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

      describe('read-only releases', () => {
        const createRelease = async (name: string) =>
          (await rq.post('/content-releases', { body: { ...newRelease(), name } })).body.data
            .id as number;

        test('marks a read-only release on the list and the details', async () => {
          const id = await createRelease(`Managed ${counter}`);
          const editable = await createRelease(`Open ${counter}`);

          const details = await rq.get(`/content-releases/${id}`);
          expect(details.body.data).toMatchObject({
            readOnly: true,
            readOnlyReason: 'Managed from the Control center',
          });

          const list = await rq.get('/content-releases?pageSize=100');
          const byId = new Map(
            list.body.data.map((release: { id: number }) => [release.id, release])
          );
          expect(byId.get(id)).toMatchObject({ readOnly: true });
          expect(byId.get(editable)).not.toHaveProperty('readOnly');
        });

        test('refuses update, delete and publish with the reason, before the plugin steps', async () => {
          const id = await createRelease(`Managed ${counter}`);
          await run('reset');

          const update = await rq.put(`/content-releases/${id}`, {
            body: newRelease({ plugins: { spaces: { space: 'de' } } }),
          });
          const remove = await rq.delete(`/content-releases/${id}`);
          const publish = await rq.post(`/content-releases/${id}/publish`);

          for (const res of [update, remove, publish]) {
            expect(res.status).toBe(400);
            expect(res.body.error.message).toBe('Managed from the Control center');
          }
          expect((await pluginCalls()).validatedIds).toEqual([]);
          expect((await rq.get(`/content-releases/${id}`)).status).toBe(200);
        });

        test('still takes entries, and answers 404 for a missing release first', async () => {
          const id = await createRelease(`Managed ${counter}`);
          const article = await documents<{ documentId: string }>(
            ctx.server,
            articleUID,
            'create',
            {
              data: { title: 'Article' },
            }
          );

          const added = await rq.post(`/content-releases/${id}/actions`, {
            body: { contentType: articleUID, entryDocumentId: article.documentId, type: 'publish' },
          });

          expect(added.status).toBe(201);
          expect((await rq.delete('/content-releases/999999')).status).toBe(404);
          expect((await rq.post('/content-releases/999999/publish')).status).toBe(404);
        });
      });

      describe('plugin group by', () => {
        test('groups the entries by the names the plugin gives', async () => {
          const created = await rq.post('/content-releases', { body: newRelease() });
          const { id } = created.body.data;

          for (const type of ['publish', 'unpublish']) {
            const article = await documents<{ documentId: string }>(
              ctx.server,
              articleUID,
              'create',
              { data: { title: `Article ${type}` } }
            );
            await rq.post(`/content-releases/${id}/actions`, {
              body: { contentType: articleUID, entryDocumentId: article.documentId, type },
            });
          }

          const res = await rq.get(`/content-releases/${id}/actions?groupBy=plugin::spaces`);

          expect(res.status).toBe(200);
          expect(Object.keys(res.body.data)).toEqual(['To publish', 'To unpublish']);
        });

        test('answers 400 for a group by no plugin added', async () => {
          const created = await rq.post('/content-releases', { body: newRelease() });

          const res = await rq.get(
            `/content-releases/${created.body.data.id}/actions?groupBy=plugin::other`
          );

          expect(res.status).toBe(400);
        });
      });
    });
  }
);
