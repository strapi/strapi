import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const collectionTypeUid: UID.ContentType = 'api::product.product';
const collectionTypeModel: ContentTypeDefinition = {
  singularName: 'product',
  pluralName: 'products',
  displayName: 'Product',
  kind: 'collectionType',
  draftAndPublish: true,
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    name: {
      type: 'string',
    },
  },
};

const singleTypeUid: UID.ContentType = 'api::homepage.homepage';
const singleTypeModel: ContentTypeDefinition = {
  singularName: 'homepage',
  pluralName: 'homepages',
  displayName: 'Homepage',
  kind: 'singleType',
  draftAndPublish: true,
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    title: {
      type: 'string',
    },
  },
};

/** A call of the preview handler, as server/preview.js records it. */
interface HandlerCall {
  params: Record<string, unknown>;
  undefinedKeys: string[];
}

describe('Preview', () => {
  let ctx: TestApp;
  let rq: Rq;
  let singleTypeEntry: { documentId: Data.DocumentID };

  // The preview handler runs in the server (server/preview.js), which keeps the params it got
  const getHandlerCalls = async (): Promise<Array<Record<string, unknown>>> => {
    const calls = await runInServer<HandlerCall[]>(ctx.server, 'preview', 'handlerCalls');

    // JSON drops the keys whose value is `undefined`: put them back, for `toHaveProperty`
    return calls.map(({ params, undefinedKeys }) => ({
      ...params,
      ...Object.fromEntries(undefinedKeys.map((key) => [key, undefined])),
    }));
  };

  const updateEntry = async ({
    uid,
    documentId,
    data,
    locale,
  }: {
    uid: UID.ContentType;
    documentId: Data.DocumentID | undefined;
    data: Record<string, unknown>;
    locale: string;
  }) => {
    const type = documentId ? 'collection-types' : 'single-types';
    const params = documentId ? `${type}/${uid}/${documentId}` : `${type}/${uid}`;

    const { body, statusCode } = await rq({
      method: 'PUT',
      url: `/content-manager/${params}`,
      body: data,
      qs: { locale },
    });
    expect(statusCode).toBe(200);

    return body.data;
  };

  const getPreviewUrl = async ({
    uid,
    documentId,
    locale,
    status,
  }: {
    uid: UID.ContentType;
    documentId: Data.DocumentID | undefined;
    locale: string;
    status: string;
  }) => {
    return rq({
      method: 'GET',
      url: `/content-manager/preview/url/${uid}`,
      qs: { documentId, locale, status },
    });
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-preview-preview',
      scaffold(app) {
        scaffoldContentType(app, collectionTypeModel);
        scaffoldContentType(app, singleTypeModel);
        scaffoldServerScript(app, path.join(__dirname, 'server/preview.js'));
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    // Update the single type to create an initial history version
    singleTypeEntry = await updateEntry({
      uid: singleTypeUid,
      documentId: undefined,
      locale: 'en',
      data: {
        title: 'Welcome',
      },
    });

    // Configure the preview URL handler
    await runInServer(ctx.server, 'preview', 'configure');
  });

  afterAll(stopAllServers);

  test('Get preview URL for collection type', async () => {
    const { body, statusCode } = await getPreviewUrl({
      uid: collectionTypeUid,
      documentId: '1',
      locale: 'en',
      status: 'draft',
    });

    expect(statusCode).toBe(200);
    expect(body.data.url).toEqual(`/preview/${collectionTypeUid}/1?locale=en&status=draft`);
  });

  test('Get preview URL for single type', async () => {
    const { body, statusCode } = await getPreviewUrl({
      uid: singleTypeUid,
      documentId: undefined,
      locale: 'en',
      status: 'draft',
    });

    expect(statusCode).toBe(200);
    expect(body.data.url).toEqual(
      `/preview/${singleTypeUid}/${singleTypeEntry.documentId}?locale=en&status=draft`
    );
  });

  test('Reject an unknown status', async () => {
    const { body, statusCode } = await getPreviewUrl({
      uid: collectionTypeUid,
      documentId: '1',
      locale: 'en',
      status: 'foo',
    });

    expect(statusCode).toBe(400);
    expect(body.error.name).toBe('ValidationError');
  });

  describe('Locale passed to the handler', () => {
    const getPreviewUrlWithQueryString = async (queryString: string) => {
      await runInServer(ctx.server, 'preview', 'clearHandlerCalls');

      const { statusCode } = await rq({
        method: 'GET',
        url: `/content-manager/preview/url/${collectionTypeUid}?${queryString}`,
      });

      expect(statusCode).toBe(200);
      const handlerCalls = await getHandlerCalls();
      expect(handlerCalls).toHaveLength(1);

      return handlerCalls[0];
    };

    test('Omits the locale when the query has none', async () => {
      const params = await getPreviewUrlWithQueryString('documentId=1&status=draft');

      expect(params).not.toHaveProperty('locale');
    });

    test('Omits the locale when the query has a bare locale parameter', async () => {
      // A bare `locale` is parsed as null, which the handler params type does not admit
      const params = await getPreviewUrlWithQueryString('documentId=1&status=draft&locale');

      expect(params).not.toHaveProperty('locale');
    });

    test('Keeps an empty locale as an empty string', async () => {
      const params = await getPreviewUrlWithQueryString('documentId=1&status=draft&locale=');

      expect(params).toHaveProperty('locale', '');
    });

    test('Passes the locale when the query has one', async () => {
      const params = await getPreviewUrlWithQueryString('documentId=1&status=draft&locale=en');

      expect(params).toEqual({ documentId: '1', locale: 'en', status: 'draft' });
    });
  });
});
