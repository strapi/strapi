import type { Core, UID } from '@strapi/types';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';
import modelsUtils from 'api-tests/models';

const noteUid: UID.ContentType = 'api::i18n-note.i18n-note';
const noteModel = {
  kind: 'collectionType',
  singularName: 'i18n-note',
  pluralName: 'i18n-notes',
  displayName: 'I18n note',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    secretNote: { type: 'string' },
  },
};

const metaComponent = (withRelation: boolean) => ({
  displayName: 'i18n-meta',
  category: 'default',
  attributes: {
    name: { type: 'string' },
    ...(withRelation ? { note: { type: 'relation', relation: 'oneToOne', target: noteUid } } : {}),
  },
});

const pageUid: UID.ContentType = 'api::i18n-page.i18n-page';
const pageModel = {
  kind: 'collectionType',
  singularName: 'i18n-page',
  pluralName: 'i18n-pages',
  displayName: 'I18n page',
  draftAndPublish: false,
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
    meta: {
      type: 'component',
      component: 'default.i18n-meta',
      repeatable: false,
      pluginOptions: { i18n: { localized: false } },
    },
  },
};

type NonLocalizedFields = {
  meta?: { name?: string; note?: Record<string, unknown> | null };
};

/**
 * The non localized fields copied to a new locale don't return the fields of the related entries
 * the user can't read, including the relations inside non localized components.
 */
describe('i18n - non localized fields with related entries', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  let adminRq: Awaited<ReturnType<typeof createAuthRequest>>;
  let readerRq: Awaited<ReturnType<typeof createAuthRequest>>;
  let creatorRq: Awaited<ReturnType<typeof createAuthRequest>>;

  const roleIds: Array<string | number> = [];
  const userIds: Array<string | number> = [];
  let pageId: number;
  let creatorPageId: number;

  const getNonLocalizedFields = async (
    rq: Awaited<ReturnType<typeof createAuthRequest>>,
    id = pageId
  ) => {
    const res = await rq({
      method: 'POST',
      url: '/i18n/content-manager/actions/get-non-localized-fields',
      body: { model: pageUid, id, locale: 'fr' },
    });

    expect(res.statusCode).toBe(200);

    return res.body.nonLocalizedFields as NonLocalizedFields;
  };

  beforeAll(async () => {
    await builder
      .addComponent(metaComponent(false))
      .addContentTypes([noteModel, pageModel])
      .addFixtures('plugin::i18n.locale', [{ name: 'French', code: 'fr' }])
      .build();

    await modelsUtils.modifyComponent(metaComponent(true));

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    adminRq = await createAuthRequest({ strapi });

    const note = await strapi.documents(noteUid).create({
      data: { label: 'Note label', secretNote: 'Secret note' },
    });
    const page = await strapi.documents(pageUid).create({
      locale: 'en',
      data: { title: 'Page', meta: { name: 'Meta', note: note.documentId } },
    });
    pageId = page.id;

    // Can read and create the pages in every locale, but can't read the notes
    const role = await utils.createRole({
      name: 'i18n-non-localized-related-entries',
      description: 'Reads the pages, not the notes',
    });
    roleIds.push(role.id);
    const pageFields = ['title', 'meta.name', 'meta.note'];
    await utils.assignPermissionsToRole(role.id, [
      {
        action: 'plugin::content-manager.explorer.read',
        subject: pageUid,
        properties: { fields: pageFields, locales: ['en', 'fr'] },
      },
      {
        action: 'plugin::content-manager.explorer.create',
        subject: pageUid,
        properties: { fields: pageFields, locales: ['en', 'fr'] },
      },
    ]);

    const user = await utils.createUser({
      firstname: 'i18n',
      lastname: 'Reader',
      email: 'i18n.non-localized-related-entries@strapi.io',
      roles: [role.id],
    });
    userIds.push(user.id);
    readerRq = await createAuthRequest({ strapi, userInfo: user });

    // Can read the pages, and the label of the notes they created only
    const creatorRole = await utils.createRole({
      name: 'i18n-non-localized-related-entries-creator',
      description: 'Reads the pages, and the labels of their own notes',
    });
    roleIds.push(creatorRole.id);
    await utils.assignPermissionsToRole(creatorRole.id, [
      {
        action: 'plugin::content-manager.explorer.read',
        subject: pageUid,
        properties: { fields: pageFields, locales: ['en', 'fr'] },
      },
      {
        action: 'plugin::content-manager.explorer.create',
        subject: pageUid,
        properties: { fields: pageFields, locales: ['en', 'fr'] },
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: noteUid,
        properties: { fields: ['label'] },
        conditions: ['admin::is-creator'],
      },
    ]);

    const creator = await utils.createUser({
      firstname: 'i18n',
      lastname: 'Creator',
      email: 'i18n.non-localized-related-entries-creator@strapi.io',
      roles: [creatorRole.id],
    });
    userIds.push(creator.id);
    creatorRq = await createAuthRequest({ strapi, userInfo: creator });

    const creatorNote = await strapi.documents(noteUid).create({
      data: { label: 'Own note label', secretNote: 'Own secret note' },
    });
    await strapi.db
      .query(noteUid)
      .update({ where: { id: creatorNote.id }, data: { createdBy: creator.id } });
    const creatorPage = await strapi.documents(pageUid).create({
      locale: 'en',
      data: { title: 'Own page', meta: { name: 'Own meta', note: creatorNote.documentId } },
    });
    creatorPageId = creatorPage.id;
  });

  afterAll(async () => {
    await utils.deleteUsersById(userIds);
    await utils.deleteRolesById(roleIds);
    await strapi.db.query('plugin::i18n.locale').deleteMany({ where: { code: { $ne: 'en' } } });

    await strapi.destroy();
    await builder.cleanup();
  });

  test('a related entry in a component only keeps its identifiers when the user cannot read it', async () => {
    const { meta } = await getNonLocalizedFields(readerRq);

    expect(meta?.name).toBe('Meta');
    expect(meta?.note).toEqual(expect.objectContaining({ documentId: expect.any(String) }));
    expect(meta?.note).not.toHaveProperty('secretNote');
    expect(meta?.note).not.toHaveProperty('label');
  });

  test('a related entry the user created keeps the fields an is-creator rule grants', async () => {
    const { meta } = await getNonLocalizedFields(creatorRq, creatorPageId);

    expect(meta?.note).toMatchObject({ label: 'Own note label' });
    expect(meta?.note).not.toHaveProperty('secretNote');
  });

  test('a related entry the user did not create only keeps its identifiers', async () => {
    const { meta } = await getNonLocalizedFields(creatorRq);

    expect(meta?.note).toEqual(expect.objectContaining({ documentId: expect.any(String) }));
    expect(meta?.note).not.toHaveProperty('label');
  });

  test('the super admin gets the related entry in full', async () => {
    const { meta } = await getNonLocalizedFields(adminRq);

    expect(meta?.note).toMatchObject({ label: 'Note label', secretNote: 'Secret note' });
  });
});
