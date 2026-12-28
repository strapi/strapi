import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

/**
 * The Settings lists send the values of plugin dropdown filters as `plugins[<pluginId>][<name>]`.
 * The routes must accept it. The controller unit tests check that they drop it before querying.
 */
const PLUGIN_FILTERS = { plugins: { spaces: { space: 'france' } } };

describe('Settings list routes with a plugins param (api)', () => {
  let ctx: TestApp;
  let rq: Client;

  const run = (action: string) =>
    runInServer(ctx.server, 'admin-settings-list-plugin-filters', action);

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-settings-list-plugin-filters',
      scaffold(app) {
        scaffoldServerScript(
          app,
          path.join(__dirname, 'server/admin-settings-list-plugin-filters.js')
        );
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  test.each(['/admin/users', '/admin/roles'])(
    '%s accepts plugins and returns the same rows',
    async (url) => {
      const withoutFilters = await rq.get(url);
      const withFilters = await rq.get(url, { query: PLUGIN_FILTERS });

      expect(withFilters.status).toBe(200);
      expect(withFilters.body).toEqual(withoutFilters.body);
    }
  );

  describeIfFeature(
    'audit-logs',
    () => ctx?.server,
    'audit logs',
    () => {
      beforeAll(async () => {
        // The login of `rq` writes its audit row after its response: the lists must not change
        // between the two requests of a test
        await vi.waitFor(
          async () => {
            expect(
              await queryDb(ctx.server, 'admin::audit-log', 'count', {
                where: { action: 'admin.auth.success' },
              })
            ).toBe(1);
          },
          { timeout: 5_000 }
        );
      });

      test('the list accepts plugins and returns the same rows', async () => {
        const withoutFilters = await rq.get('/admin/audit-logs');
        const withFilters = await rq.get('/admin/audit-logs', { query: PLUGIN_FILTERS });

        expect(withFilters.status).toBe(200);
        expect(withFilters.body).toEqual(withoutFilters.body);
      });

      test('the export accepts plugins', async () => {
        const res = await rq.get('/admin/audit-logs/export', { query: PLUGIN_FILTERS });

        expect(res.status).toBe(200);
      });

      test('the export applies a plugin scope like the list', async () => {
        // The hidden row comes first: the export stops at the last row the scope keeps
        await queryDb(ctx.server, 'admin::audit-log', 'create', {
          data: { action: 'scope.hidden', date: new Date(), payload: {} },
        });
        await queryDb(ctx.server, 'admin::audit-log', 'create', {
          data: { action: 'scope.kept', date: new Date(), payload: {} },
        });

        // Like a scoping plugin: the scope reads the plugin value of the current request
        await run('registerDemoScope');

        try {
          const query = { plugins: { demo: { action: 'scope.kept' } } };
          const list = await rq.get('/admin/audit-logs', { query });
          // Uncompressed: with gzip the controller starts piping inside the request, which keeps
          // the request context even without the fix
          const exported = await rq.get('/admin/audit-logs/export', {
            query,
            headers: { 'Accept-Encoding': 'identity' },
          });
          const exportedText = String(exported.body);

          expect(list.body.results.map(({ action }: { action: string }) => action)).toEqual([
            'scope.kept',
          ]);
          expect(exported.status).toBe(200);
          expect(exportedText).toContain('scope.kept');
          expect(exportedText).not.toContain('scope.hidden');
        } finally {
          await run('unregisterDemoScope');
        }
      });
    }
  );
});
