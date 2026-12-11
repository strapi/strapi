/**
 * Integration test for the collectionType to singleType switch through update-schema
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import type { Rq } from '../content-manager/utils/rq';
import { bootId, createAdminRq, ignoreSchemaFileChanges, waitForRestart } from './utils/restart';

const MANY_UID: UID.ContentType = 'api::kind-switch-many.kind-switch-many';
const SINGLE_UID: UID.ContentType = 'api::kind-switch-single.kind-switch-single';
const LOCALIZED_UID: UID.ContentType = 'api::kind-switch-localized.kind-switch-localized';

const manyModel = {
  uid: MANY_UID,
  displayName: 'Kind Switch Many',
  singularName: 'kind-switch-many',
  pluralName: 'kind-switch-manies',
  kind: 'collectionType' as const,
  draftAndPublish: false,
  attributes: { title: { type: 'string' } },
};

const singleModel = {
  uid: SINGLE_UID,
  displayName: 'Kind Switch Single',
  singularName: 'kind-switch-single',
  pluralName: 'kind-switch-singles',
  kind: 'collectionType' as const,
  draftAndPublish: true,
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
  },
};

const localizedModel = {
  ...singleModel,
  uid: LOCALIZED_UID,
  displayName: 'Kind Switch Localized',
  singularName: 'kind-switch-localized',
  pluralName: 'kind-switch-localizeds',
};

let ctx: TestApp;
let rq: Rq;
let bootBeforeWrite: string | undefined;

const restart = async () => {
  await ctx.server.restart();
  rq = await createAdminRq(ctx.server);
};

const updateSchema = async (...contentTypes: Array<Record<string, unknown>>) => {
  bootBeforeWrite = await bootId(ctx.server);

  return rq({
    method: 'POST',
    url: '/content-type-builder/update-schema',
    body: { data: { contentTypes, components: [] } },
  });
};

const manyUpdate = (kind: string, displayName = manyModel.displayName) => ({
  action: 'update',
  uid: MANY_UID,
  displayName,
  kind,
  draftAndPublish: false,
  attributes: [{ action: 'update', name: 'title', properties: { type: 'string' } }],
});

const localizedSingleTypeUpdate = (model: typeof singleModel) => ({
  action: 'update',
  uid: model.uid,
  displayName: model.displayName,
  kind: 'singleType',
  draftAndPublish: true,
  pluginOptions: { i18n: { localized: true } },
  attributes: [
    {
      action: 'update',
      name: 'title',
      properties: { type: 'string', pluginOptions: { i18n: { localized: true } } },
    },
  ],
});

const loadedSchema = async (uid: UID.ContentType) => {
  const res = await rq({ method: 'GET', url: `/content-type-builder/content-types/${uid}` });

  expect(res.statusCode).toBe(200);
  return res.body.data.schema as { kind: string; displayName: string };
};

describe('Content Type Builder - update-schema kind switch with existing rows', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'ctb-kind-switch',
      scaffold(app) {
        ignoreSchemaFileChanges(app);
        scaffoldContentType(app, manyModel);
        scaffoldContentType(app, singleModel);
        scaffoldContentType(app, localizedModel);
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        locales: [{ code: 'fr', name: 'French (fr)' }],
      },
    });
    rq = await createAdminRq(ctx.server);

    await documents(ctx.server, MANY_UID, 'create', { data: { title: 'First' } });
    await documents(ctx.server, MANY_UID, 'create', { data: { title: 'Second' } });

    const { documentId } = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      SINGLE_UID,
      'create',
      { locale: 'en', data: { title: 'English' } }
    );
    await documents(ctx.server, SINGLE_UID, 'update', {
      documentId,
      locale: 'fr',
      data: { title: 'French' },
    });
    await documents(ctx.server, SINGLE_UID, 'publish', { documentId, locale: '*' });

    // A document with draft and published rows in two locales
    const published = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      LOCALIZED_UID,
      'create',
      { locale: 'en', data: { title: 'Published' } }
    );
    await documents(ctx.server, LOCALIZED_UID, 'update', {
      documentId: published.documentId,
      locale: 'fr',
      data: { title: 'Publié' },
    });
    await documents(ctx.server, LOCALIZED_UID, 'publish', {
      documentId: published.documentId,
      locale: '*',
    });
    // A second document that only has a draft in the non-default locale
    await documents(ctx.server, LOCALIZED_UID, 'create', {
      locale: 'fr',
      data: { title: 'Brouillon' },
    });
  });

  afterAll(stopAllServers);

  test('refuses to convert a collection type holding several documents', async () => {
    const res = await updateSchema(manyUpdate('singleType'));

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe(
      'You cannot convert a collectionType to a singleType when having multiple entries in DB'
    );

    await restart();

    expect((await loadedSchema(MANY_UID)).kind).toBe('collectionType');
    expect(await queryDb(ctx.server, MANY_UID, 'count')).toBe(2);
  });

  test('refuses to convert when another document only has a draft in another locale', async () => {
    // 2 draft + 2 published rows for the first document, 1 fr draft row for the second
    expect(await queryDb(ctx.server, LOCALIZED_UID, 'count')).toBe(5);

    const res = await updateSchema(localizedSingleTypeUpdate(localizedModel));

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe(
      'You cannot convert a collectionType to a singleType when having multiple entries in DB'
    );

    await restart();

    expect((await loadedSchema(LOCALIZED_UID)).kind).toBe('collectionType');
    expect(await queryDb(ctx.server, LOCALIZED_UID, 'count')).toBe(5);
  });

  test('saves a collection type holding several documents when the kind does not change', async () => {
    const res = await updateSchema(manyUpdate('collectionType', 'Kind Switch Many Renamed'));

    expect(res.statusCode).toBe(200);

    rq = await waitForRestart(ctx.server, bootBeforeWrite);

    const schema = await loadedSchema(MANY_UID);
    expect(schema.kind).toBe('collectionType');
    expect(schema.displayName).toBe('Kind Switch Many Renamed');
    expect(await queryDb(ctx.server, MANY_UID, 'count')).toBe(2);
  });

  test('converts a collection type whose only document has draft, published and locale rows', async () => {
    // One document: a draft and a published row in each of two locales
    expect(await queryDb(ctx.server, SINGLE_UID, 'count')).toBe(4);

    const res = await updateSchema(localizedSingleTypeUpdate(singleModel));

    expect(res.statusCode).toBe(200);

    rq = await waitForRestart(ctx.server, bootBeforeWrite);

    expect((await loadedSchema(SINGLE_UID)).kind).toBe('singleType');
    expect(await queryDb(ctx.server, SINGLE_UID, 'count')).toBe(4);
  });
});
