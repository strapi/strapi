import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

type Product = { id: Data.ID; documentId: Data.DocumentID; locale: string; publishedAt: unknown };
type DocumentWithMetadata = {
  data: { status: string };
  meta: {
    availableLocales: Array<Record<string, unknown>>;
    availableStatus: Array<Record<string, unknown>>;
  };
};

let ctx: TestApp;
let rq: Rq;
const formatDocument = (uid: UID.ContentType, document: Product | undefined, opts: object) =>
  runInServer<DocumentWithMetadata>(ctx.server, 'document-metadata', 'formatDocument', {
    uid,
    document,
    opts,
  });

const PRODUCT_UID: UID.ContentType = 'api::product.product';

const featuresCompo = {
  displayName: 'features',
  attributes: {
    name: {
      type: 'string',
      required: true,
    },
    description: {
      type: 'text',
      minLength: 4,
      maxLength: 100,
    },
    slogan: {
      type: 'string',
    },
  },
};

const product = {
  attributes: {
    name: {
      type: 'string',
      required: true,
    },
    // The schema contains different types of fields that require validation
    // This is to ensure that when we request metadata for these documents
    // that the available locales contain data for any fields that require
    // validation. In order to enable error states in bulk action UI modals
    category: {
      type: 'string',
      maxLength: 10,
    },
    price: {
      type: 'integer',
      max: 10,
    },
    features: {
      required: true,
      type: 'component',
      repeatable: false,
      component: 'default.features',
    },
    // TODO - Add other fields with validation requirements
    shopName: {
      type: 'string',
    },
  },
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  draftAndPublish: true,
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
  description: '',
};

const getProduct = async (documentId: Data.DocumentID, locale?: string, status?: string) => {
  return documents<Product>(ctx.server, PRODUCT_UID, 'findOne', { documentId, locale, status });
};

const createProduct = async (identifier: string, locale: string, status: string) => {
  return documents<Product>(ctx.server, PRODUCT_UID, 'create', {
    data: {
      name: `prod-${identifier}-${locale}-${status}`,
      features: {
        name: `${identifier}-Feature1-${locale}`,
        description: `${identifier}-Description1`,
        slogan: `${identifier}-Slogan1`,
      },
    },
  });
};

const createProductWithCreator = async (identifier: string, locale: string, status: string) => {
  const res = await rq({
    method: 'POST',
    url: `/content-manager/collection-types/${PRODUCT_UID}`,
    body: {
      name: `prod-${identifier}-${locale}-${status}`,
      features: {
        name: `${identifier}-Feature1-${locale}`,
        description: `${identifier}-Description1`,
        slogan: `${identifier}-Slogan1`,
      },
    },
  });

  expect(res.statusCode).toBe(201);

  return res.body.data;
};

const createProductLocale = async (documentId: Data.DocumentID, locale: string, status: string) => {
  return documents<Product>(ctx.server, PRODUCT_UID, 'update', {
    documentId,
    locale,
    data: {
      name: `prod-${locale}-${status}`,
      features: {
        name: `Feature1-${locale}`,
        description: `Description1-${locale}`,
        slogan: `Slogan1-${locale}`,
      },
    },
  });
};

const createProductQuery = async (
  id: Data.DocumentID,
  locale: string,
  status: string,
  data: Record<string, unknown> = {}
) => {
  await queryDb(ctx.server, PRODUCT_UID, 'create', {
    data: {
      documentId: id,
      name: `prod-${id}-${locale}-${status}`,
      locale,
      publishedAt: status === 'published' ? '2024-02-16' : null,
      ...data,
    },
  });
};

const publish = (draft: Product) =>
  documents<{ entries: Product[] }>(ctx.server, PRODUCT_UID, 'publish', draft);

describe('CM API - Document metadata', () => {
  const extraLocaleCode = 'fr';

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-document-metadata',
      scaffold(app) {
        scaffoldComponent(app, { uid: 'default.features', ...featuresCompo });
        scaffoldContentType(app, product);
        scaffoldServerScript(app, path.join(__dirname, 'server/document-metadata.js'));
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const res = await rq({
      method: 'POST',
      url: '/i18n/locales',
      body: {
        code: extraLocaleCode,
        name: `Locale name: (${extraLocaleCode})`,
        isDefault: false,
      },
    });

    expect(res.statusCode).toBe(200);
  });

  afterAll(stopAllServers);

  test('Returns empty metadata when there is only a draft', async () => {
    const identifier = 'product-empty-metadata';
    const { documentId } = await createProduct(identifier, 'en', 'draft');

    const product = await getProduct(documentId);
    const { data, meta } = await formatDocument(PRODUCT_UID, product, {});

    expect(data.status).toBe('draft');
    expect(meta.availableLocales).toEqual([]);
    expect(meta.availableStatus).toEqual([]);
  });

  test('Returns availableStatus when draft has a published version', async () => {
    const identifier = 'product-available-status';

    const draftProduct = await createProduct(identifier, 'en', 'draft');

    await publish(draftProduct);

    const { data, meta } = await formatDocument(PRODUCT_UID, draftProduct, {});

    expect(data.status).toBe('published');
    expect(meta.availableLocales).toEqual([]);
    expect(meta.availableStatus).toMatchObject([
      {
        locale: 'en',
        publishedAt: expect.any(String),
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        createdBy: expect.any(Object),
        updatedBy: expect.any(Object),
        // TODO
        // status: 'published',
      },
    ]);
  });

  test('Returns availableStatus when published version has a draft version', async () => {
    const identifier = 'product-available-status-published';
    const draftProduct = await createProduct(identifier, 'en', 'draft');
    const publishedProduct = (await publish(draftProduct)).entries.at(0);

    const { meta } = await formatDocument(PRODUCT_UID, publishedProduct, {});

    expect(meta.availableLocales).toEqual([]);
    expect(meta.availableStatus).toMatchObject([
      {
        locale: 'en',
        publishedAt: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        createdBy: expect.any(Object),
        updatedBy: expect.any(Object),
        // TODO
        // status: 'published',
      },
    ]);
  });

  test('Returns available locales when there are multiple locales', async () => {
    const identifier = 'product-available-locales';
    const defaultLocaleDocument = await createProduct(identifier, 'en', 'draft');

    const { documentId } = defaultLocaleDocument;
    await createProductLocale(documentId, 'fr', 'draft');

    const { meta } = await formatDocument(PRODUCT_UID, defaultLocaleDocument, {});

    expect(meta.availableLocales).toMatchObject([
      {
        locale: 'fr',
        status: 'draft',
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      },
    ]);
    expect(meta.availableStatus).toEqual([]);
  });

  test('Returns modified status when draft is different from published version', async () => {
    // Published versions should have different dates
    // We use the DB query layer here so we have control over the dates
    const documentId: Data.DocumentID = 'product-modified-status';
    await createProductQuery(documentId, 'en', 'draft');
    await createProductQuery(documentId, 'en', 'published', { updatedAt: '2024-02-11' });
    await createProductQuery(documentId, 'fr', 'draft');
    await createProductQuery(documentId, 'fr', 'published', { updatedAt: '2024-02-11' });

    const draftProduct = await getProduct(documentId, 'en', 'draft');
    const { data, meta } = await formatDocument(PRODUCT_UID, draftProduct, {});

    expect(data.status).toBe('modified');
    expect(meta.availableLocales).toMatchObject([{ locale: 'fr', status: 'modified' }]);
    // expect(meta.availableStatus).toMatchObject([{ status: 'modified' }]);

    const publishedProduct = await getProduct(documentId, 'en', 'published');
    const { data: dataPublished, meta: metaPublished } = await formatDocument(
      PRODUCT_UID,
      publishedProduct,
      {}
    );

    expect(dataPublished.status).toBe('modified');
    expect(metaPublished.availableLocales).toMatchObject([{ locale: 'fr', status: 'modified' }]);
  });

  test('Return available locales with non-localized scalar fields for prefilling', async () => {
    // Create products with different locales. The metadata should include
    // non-localized scalar fields in availableLocales to support prefilling
    // when creating a new locale. Validation fields for other locales are
    // no longer included — server-side validation handles other locales
    // during bulk publish operations.
    const defaultLocaleProduct = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${PRODUCT_UID}`,
      body: {
        name: `prod-en-draft`,
        category: 'Cat-1-en',
        price: 1,
        features: {
          name: 'Feature 1 en',
          description: 'Description 1',
          slogan: 'Slogan 1',
        },
      },
    });
    const documentId = defaultLocaleProduct.body.data.documentId;

    await rq({
      method: 'PUT',
      url: `/content-manager/collection-types/${PRODUCT_UID}/${documentId}`,
      body: {
        name: `prod-${extraLocaleCode}-draft`,
        category: `Cat-1-${extraLocaleCode}`,
        price: 1,
        features: {
          name: `Feature 1 ${extraLocaleCode}`,
          description: 'Description 1',
          slogan: 'Slogan 1',
        },
      },
      qs: { locale: extraLocaleCode },
    });

    const draftProduct = await getProduct(documentId, 'en', 'draft');
    const { meta } = await formatDocument(PRODUCT_UID, draftProduct, {});

    const expectedLocaleData = {
      documentId: expect.any(String),
      id: expect.any(Number),
      locale: extraLocaleCode,
      name: 'prod-fr-draft',
      category: 'Cat-1-fr',
      price: 1,
      status: 'draft',
      publishedAt: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    };
    expect(meta.availableLocales).toMatchObject([expectedLocaleData]);
    // The data should include the non-localized fields in the available locales
    // to auto fill the form when creating a new locale
    const neededKeys = ['shopName'];
    neededKeys.forEach((key) => {
      expect(meta.availableLocales[0]).toHaveProperty(key);
    });

    expect(meta.availableStatus).toEqual([]);
  });

  test('Does not return any sensitive information in the available status', async () => {
    const identifier = 'product-sensitive-info-test';

    const draftProduct = await createProductWithCreator(identifier, 'en', 'draft');

    const publishedProduct = (await publish(draftProduct)).entries.at(0);

    const { data, meta } = await formatDocument(PRODUCT_UID, publishedProduct, {});

    expect(data.status).toBe('published');

    expect(meta.availableStatus.length).toEqual(1);
    expect(meta.availableStatus[0]).toEqual(
      expect.not.objectContaining({
        createdBy: expect.objectContaining({
          password: expect.anything(),
        }),
        updatedBy: expect.objectContaining({
          password: expect.anything(),
        }),
      })
    );
  });
});
