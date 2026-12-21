import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../../../core/content-manager/utils/rq';

const noteUid: UID.ContentType = 'api::i18n-note.i18n-note';
const noteModel: ContentTypeDefinition = {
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

const metaComponent: ComponentDefinition = {
  displayName: 'i18n-meta',
  uid: 'default.i18n-meta',
  attributes: {
    name: { type: 'string' },
    note: { type: 'relation', relation: 'oneToOne', target: noteUid },
  },
};

const pageUid: UID.ContentType = 'api::i18n-page.i18n-page';
const pageModel: ContentTypeDefinition = {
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

const pageFields = ['title', 'meta.name', 'meta.note'];

// Can read and create the pages in every locale, but can't read the notes
const readerRole = {
  name: 'i18n-non-localized-related-entries',
  code: 'i18n-non-localized-related-entries',
  description: 'Reads the pages, not the notes',
  permissions: [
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
  ],
};

const readerUser = {
  firstname: 'i18n',
  lastname: 'Reader',
  email: 'i18n.non-localized-related-entries@strapi.io',
  password: 'Reader123',
  roles: [readerRole.code],
};

// Can read the pages, and the label of the notes they created only
const creatorRole = {
  name: 'i18n-non-localized-related-entries-creator',
  code: 'i18n-non-localized-related-entries-creator',
  description: 'Reads the pages, and the labels of their own notes',
  permissions: [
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
  ],
};

const creatorUser = {
  firstname: 'i18n',
  lastname: 'Creator',
  email: 'i18n.non-localized-related-entries-creator@strapi.io',
  password: 'Creator123',
  roles: [creatorRole.code],
};

type NonLocalizedFields = {
  meta?: { name?: string; note?: Record<string, unknown> | null };
};

/**
 * The non localized fields copied to a new locale don't return the fields of the related entries
 * the user can't read, including the relations inside non localized components.
 */
describe('i18n - non localized fields with related entries', () => {
  let ctx: TestApp;
  let adminRq: Rq;
  let readerRq: Rq;
  let creatorRq: Rq;

  let pageId: number;
  let creatorPageId: number;

  const getNonLocalizedFields = async (rq: Rq, id = pageId) => {
    const res = await rq({
      method: 'POST',
      url: '/i18n/content-manager/actions/get-non-localized-fields',
      body: { model: pageUid, id, locale: 'fr' },
    });

    expect(res.statusCode).toBe(200);

    return res.body.nonLocalizedFields as NonLocalizedFields;
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-non-localized-related-entries',
      scaffold(app) {
        scaffoldComponent(app, metaComponent);
        [noteModel, pageModel].forEach((model) => scaffoldContentType(app, model));
      },
      seed: {
        locales: [{ code: 'fr', name: 'French' }],
        adminRoles: [readerRole, creatorRole],
        adminUsers: [SUPER_ADMIN, readerUser, creatorUser],
        entries: [
          { uid: noteUid, ref: 'note', data: { label: 'Note label', secretNote: 'Secret note' } },
          {
            uid: pageUid,
            ref: 'page',
            locale: 'en',
            data: { title: 'Page', meta: { name: 'Meta', note: { $ref: 'note' } } },
          },
          {
            uid: noteUid,
            ref: 'creatorNote',
            data: { label: 'Own note label', secretNote: 'Own secret note' },
          },
          {
            uid: pageUid,
            ref: 'creatorPage',
            locale: 'en',
            data: { title: 'Own page', meta: { name: 'Own meta', note: { $ref: 'creatorNote' } } },
          },
        ],
      },
    });

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    readerRq = asRq(await createAdminClient(ctx.server, readerUser));
    creatorRq = asRq(await createAdminClient(ctx.server, creatorUser));

    const entry = (ref: string) => ctx.seeded.entries.find((seeded) => seeded.ref === ref)!;
    pageId = entry('page').id;
    creatorPageId = entry('creatorPage').id;

    // The creator created the note: the is-creator rule grants its label
    const creator = ctx.seeded.adminUsers.find(({ email }) => email === creatorUser.email)!;
    await queryDb(ctx.server, noteUid, 'update', {
      where: { id: entry('creatorNote').id },
      data: { createdBy: creator.id },
    });
  });

  afterAll(stopAllServers);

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
