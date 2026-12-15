import { afterAll, beforeAll, expect, test } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

/**
 * The releases list sends the values of plugin dropdown filters as `plugins[<pluginId>][<name>]`.
 * The route must accept it. The controller unit test checks that it drops it before querying.
 */
let ctx: TestApp;
let rq: Client;

beforeAll(async () => {
  ctx = await setupApp({ name: 'releases-list-plugin-filters' });
  rq = await createAdminClient(ctx.server, SUPER_ADMIN);
});

afterAll(stopAllServers);

describeIfFeature(
  'cms-content-releases',
  () => ctx?.server,
  'Releases list with a plugins param (api)',
  () => {
    test('accepts plugins and returns the same releases', async () => {
      await rq.post('/content-releases', {
        body: { name: 'Spring', scheduledAt: null, timezone: null },
      });

      const withoutFilters = await rq.get('/content-releases', { query: { page: 1 } });
      const withFilters = await rq.get('/content-releases', {
        query: { page: 1, plugins: { spaces: { space: 'france' } } },
      });

      expect(withoutFilters.body.data).toHaveLength(1);
      expect(withFilters.status).toBe(200);
      expect(withFilters.body).toEqual(withoutFilters.body);
    });
  }
);
