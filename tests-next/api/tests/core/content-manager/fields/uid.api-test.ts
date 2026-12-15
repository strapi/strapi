import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

describe('Test type UID', () => {
  describe('No targetField, required=false, not length limits', () => {
    const model = {
      displayName: 'With uid',
      singularName: 'withuid',
      pluralName: 'withuids',
      attributes: {
        slug: {
          type: 'uid',
        },
      },
    };

    beforeAll(async () => {
      ctx = await setupApp({
        name: 'cm-fields-uid',
        scaffold(app) {
          scaffoldContentType(app, model);
        },
      });

      rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    });

    afterAll(stopAllServers);

    test('Creates an entry successfully', async () => {
      const res = await rq.post('/content-manager/collection-types/api::withuid.withuid', {
        body: {
          slug: 'valid-uid',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({
        slug: 'valid-uid',
      });
    });

    test('Throws error on duplicate value', async () => {
      const res = await rq.post('/content-manager/collection-types/api::withuid.withuid', {
        body: {
          slug: 'duplicate-uid',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({
        slug: 'duplicate-uid',
      });

      const conflicting = await rq.post('/content-manager/collection-types/api::withuid.withuid', {
        body: {
          slug: 'duplicate-uid',
        },
      });

      expect(conflicting.statusCode).toBe(400);
    });

    test('Can set value to be null', async () => {
      const res = await rq.post('/content-manager/collection-types/api::withuid.withuid', {
        body: {
          slug: null,
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({
        slug: null,
      });
    });
  });

  describe('Value validation', () => {
    const model = {
      displayName: 'With uid',
      singularName: 'withuid',
      pluralName: 'withuids',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
      attributes: {
        slug: {
          type: 'uid',
        },
      },
    };

    const locales = ['en', 'fr'];
    beforeAll(async () => {
      ctx = await setupApp({
        name: 'cm-fields-uid-i18n',
        scaffold(app) {
          scaffoldContentType(app, model);
        },
        seed: {
          locales: locales.map((locale) => ({ code: locale, name: `${locale}` })),
          adminUsers: [SUPER_ADMIN],
        },
      });

      rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    });

    afterAll(stopAllServers);

    test('Values should not have to be unique across different locales', async () => {
      const value = 'valid-uid';

      const endpoint = '/content-manager/collection-types/api::withuid.withuid';
      const englishEndpoint = `${endpoint}?locale=${locales[0]}`;
      const frenchEndpoint = `${endpoint}?locale=${locales[1]}`;

      const res = await rq.post(englishEndpoint, {
        body: {
          slug: value,
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({
        slug: value,
      });

      // Test that we cannot create a new entry with the same value in the same locale
      const sameLocaleResult = await rq.post(englishEndpoint, {
        body: {
          slug: value,
        },
      });
      expect(sameLocaleResult.statusCode).toBe(400);

      // Test that we can create a new entry with the same value in a different locale
      const newLocaleResult = await rq.post(frenchEndpoint, {
        body: {
          slug: value,
        },
      });
      expect(newLocaleResult.statusCode).toBe(201);
    });
  });

  describe('No targetField, required, no length limits', () => {
    const model = {
      displayName: 'withrequireduid',
      singularName: 'withrequireduid',
      pluralName: 'withrequireduids',
      attributes: {
        slug: {
          type: 'uid',
          required: true,
        },
      },
    };

    beforeAll(async () => {
      ctx = await setupApp({
        name: 'cm-fields-uid-required',
        scaffold(app) {
          scaffoldContentType(app, model);
        },
      });

      rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    });

    afterAll(stopAllServers);

    test('Creates an entry successfully', async () => {
      const res = await rq.post(
        '/content-manager/collection-types/api::withrequireduid.withrequireduid',
        {
          body: {
            slug: 'valid-uid',
          },
        }
      );

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({
        slug: 'valid-uid',
      });
    });

    test('Throws error on duplicate value', async () => {
      const res = await rq.post(
        '/content-manager/collection-types/api::withrequireduid.withrequireduid',
        {
          body: {
            slug: 'duplicate-uid',
          },
        }
      );

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({
        slug: 'duplicate-uid',
      });

      const conflicting = await rq.post(
        '/content-manager/collection-types/api::withrequireduid.withrequireduid',
        {
          body: {
            slug: 'duplicate-uid',
          },
        }
      );

      expect(conflicting.statusCode).toBe(400);
    });

    // TODO: Fix uniqueness and validations in document service -
    test.skip('Cannot set value to be null', async () => {
      const createRes = await rq.post(
        '/content-manager/collection-types/api::withrequireduid.withrequireduid',
        {
          body: {
            slug: null,
          },
        }
      );

      const res = await rq.post(
        `/content-manager/collection-types/api::withrequireduid.withrequireduid/${createRes.body.data.documentId}/actions/publish`
      );

      expect(res.statusCode).toBe(400);
    });
  });
});
