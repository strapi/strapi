import fs from 'fs';
import path from 'path';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest, createRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

/**
 * `GET /upload/files/:id/references`, gated by the `unstableMediaLibraryAssetUsage` future flag:
 * the documents that use a file, as the user is allowed to see them. How references are resolved
 * (components, dynamic zones, statuses) is covered by `asset-references.test.api.ts`.
 */
const FUTURE_FLAG = 'features.future.unstableMediaLibraryAssetUsage';
const ARTICLE_UID = 'api::file-refs-article.file-refs-article';
const NOTE_UID = 'api::file-refs-note.file-refs-note';
const SECRET_UID = 'api::file-refs-secret.file-refs-secret';
const SEO_UID = 'default.file-refs-seo';

const localized = { pluginOptions: { i18n: { localized: true } } };

const seoComponent = {
  displayName: 'file-refs-seo',
  attributes: {
    image: { type: 'media', multiple: false, required: true },
  },
};

const articleModel = {
  displayName: 'File refs article',
  singularName: 'file-refs-article',
  pluralName: 'file-refs-articles',
  draftAndPublish: true,
  ...localized,
  attributes: {
    title: { type: 'string', ...localized },
    cover: { type: 'media', multiple: false, required: true, ...localized },
    gallery: { type: 'media', multiple: true, ...localized },
    seo: { type: 'component', component: SEO_UID, ...localized },
  },
};

const noteModel = {
  displayName: 'File refs note',
  singularName: 'file-refs-note',
  pluralName: 'file-refs-notes',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    attachment: { type: 'media', multiple: false },
  },
};

const secretModel = {
  displayName: 'File refs secret',
  singularName: 'file-refs-secret',
  pluralName: 'file-refs-secrets',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    attachment: { type: 'media', multiple: false },
  },
};

describe('Upload admin API - file references', () => {
  const builder = createTestBuilder();
  let strapi: any;
  let utils: any;
  let rq: any;
  let enOnlyRq: any;
  let creatorOnlyRq: any;
  let ownArticlesRq: any;
  let noTitleRq: any;
  let noCoverRq: any;
  let uploadOnlyTokenRq: any;
  let enOnlyTokenRq: any;
  const roles: any[] = [];
  const tokenIds: number[] = [];
  const users: any[] = [];

  // file name -> file id
  const files: Record<string, number> = {};

  const upload = async (name: string) => {
    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData: {
        files: fs.createReadStream(path.join(__dirname, '../utils/rec.jpg')),
        fileInfo: JSON.stringify({ name }),
      },
    });

    files[name] = res.body[0].id;
  };

  const findReferences = (request: any, name: string, qs: Record<string, unknown> = {}) =>
    request({ method: 'GET', url: `/upload/files/${files[name]}/references`, qs });

  const createRestrictedUser = async (name: string, permissions: Record<string, unknown>[]) => {
    const role = await utils.createRole({ name, description: name });
    await utils.assignPermissionsToRole(role.id, permissions);
    roles.push(role);

    const user = await utils.createUser({
      firstname: name,
      lastname: 'User',
      email: `${name}@strapi.io`,
      roles: [role.id],
    });
    users.push(user);

    return createAuthRequest({ strapi, userInfo: user });
  };

  /** An admin token owned by the super admin, holding only the given permissions */
  const createAdminToken = async (name: string, adminPermissions: Record<string, unknown>[]) => {
    const res = await rq({
      method: 'POST',
      url: '/admin/admin-tokens',
      body: { name, adminPermissions },
    });

    tokenIds.push(res.body.data.id);

    return createRequest({ strapi }).setToken(res.body.data.accessKey);
  };

  beforeAll(async () => {
    await builder
      .addComponent(seoComponent)
      .addContentType(articleModel)
      .addContentType(noteModel)
      .addContentType(secretModel)
      .build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    rq = await createAuthRequest({ strapi });

    strapi.config.set(FUTURE_FLAG, true);

    await rq({
      method: 'POST',
      url: '/i18n/locales',
      body: { code: 'fr', name: 'French (fr)', isDefault: false },
    });

    enOnlyRq = await createRestrictedUser('file-refs-en-only', [
      { action: 'plugin::upload.read', subject: null },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: ARTICLE_UID,
        properties: { locales: ['en'] },
      },
      { action: 'plugin::content-manager.explorer.read', subject: NOTE_UID },
    ]);

    creatorOnlyRq = await createRestrictedUser('file-refs-creator-only', [
      { action: 'plugin::upload.read', subject: null, conditions: ['admin::is-creator'] },
    ]);

    ownArticlesRq = await createRestrictedUser('file-refs-own-articles', [
      { action: 'plugin::upload.read', subject: null },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: ARTICLE_UID,
        properties: { locales: ['en', 'fr'] },
        conditions: ['admin::is-creator'],
      },
    ]);
    const ownArticlesUser = users[users.length - 1];

    noTitleRq = await createRestrictedUser('file-refs-no-title', [
      { action: 'plugin::upload.read', subject: null },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: ARTICLE_UID,
        properties: { locales: ['en', 'fr'], fields: ['cover', 'gallery', 'seo.image'] },
      },
    ]);

    noCoverRq = await createRestrictedUser('file-refs-no-cover', [
      { action: 'plugin::upload.read', subject: null },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: ARTICLE_UID,
        properties: { locales: ['en', 'fr'], fields: ['title', 'gallery', 'seo.image'] },
      },
    ]);

    const uploadRead = {
      action: 'plugin::upload.read',
      subject: null,
      properties: {},
      conditions: [],
    };

    uploadOnlyTokenRq = await createAdminToken('file-refs-upload-only', [uploadRead]);
    enOnlyTokenRq = await createAdminToken('file-refs-en-only', [
      uploadRead,
      {
        action: 'plugin::content-manager.explorer.read',
        subject: ARTICLE_UID,
        properties: { locales: ['en'] },
        conditions: [],
      },
    ]);

    await upload('filler.jpg');
    await upload('shared.jpg');
    await upload('unused.jpg');

    const articles = strapi.documents(ARTICLE_UID);

    // Published in en with the file in a required field, and a never published fr draft
    const alpha = await articles.create({
      locale: 'en',
      data: { title: 'Alpha', cover: files['shared.jpg'] },
    });
    await articles.publish({ documentId: alpha.documentId, locale: 'en' });
    await articles.update({
      documentId: alpha.documentId,
      locale: 'fr',
      data: { title: 'Alpha fr', cover: files['filler.jpg'], gallery: [files['shared.jpg']] },
    });

    // A draft using the file in the required field of a component, created by the own-articles user
    const beta = await articles.create({
      locale: 'en',
      data: { title: 'Beta', cover: files['filler.jpg'], seo: { image: files['shared.jpg'] } },
    });
    // Beta only has an en draft, so this is its only row
    await strapi.db.query(ARTICLE_UID).update({
      where: { documentId: beta.documentId },
      data: { createdBy: ownArticlesUser.id },
    });

    // Published without the file, which only its draft uses afterwards
    const gamma = await articles.create({
      locale: 'en',
      data: { title: 'Gamma', cover: files['filler.jpg'] },
    });
    await articles.publish({ documentId: gamma.documentId, locale: 'en' });
    await articles.update({
      documentId: gamma.documentId,
      locale: 'en',
      data: { gallery: [files['shared.jpg']] },
    });

    await strapi.documents(NOTE_UID).create({
      data: { title: 'Delta', attachment: files['shared.jpg'] },
    });

    await strapi.documents(SECRET_UID).create({
      data: { title: 'Epsilon', attachment: files['shared.jpg'] },
    });

    // Only in fr, so the title cannot come from the default locale
    await articles.create({
      locale: 'fr',
      data: { title: 'Zeta', cover: files['shared.jpg'] },
    });
  });

  afterAll(async () => {
    strapi.config.set(FUTURE_FLAG, false);

    await rq({
      method: 'POST',
      url: '/upload/actions/bulk-delete',
      body: { fileIds: Object.values(files) },
    });

    for (const id of tokenIds) {
      await rq({ method: 'DELETE', url: `/admin/admin-tokens/${id}` });
    }

    await utils.deleteUsersById(users.map(({ id }) => id));
    await utils.deleteRolesById(roles.map(({ id }) => id));

    await strapi.db.query('plugin::i18n.locale').deleteMany({ where: { code: { $ne: 'en' } } });

    await strapi.destroy();
    await builder.cleanup();
  });

  const byTitle = (res: any, title: string) =>
    res.body.data.find((document: any) => document.title === title);

  test('returns 404 when the future flag is off', async () => {
    strapi.config.set(FUTURE_FLAG, false);

    try {
      const res = await findReferences(rq, 'shared.jpg');

      expect(res.statusCode).toBe(404);
    } finally {
      strapi.config.set(FUTURE_FLAG, true);
    }
  });

  test('returns 404 for a file that does not exist', async () => {
    const res = await rq({ method: 'GET', url: '/upload/files/999999/references' });

    expect(res.statusCode).toBe(404);
  });

  test('returns 403 when the read permission conditions exclude the file', async () => {
    const res = await findReferences(creatorOnlyRq, 'shared.jpg');

    expect(res.statusCode).toBe(403);
  });

  test('returns 400 for an unknown status', async () => {
    const res = await findReferences(rq, 'shared.jpg', { status: 'archived' });

    expect(res.statusCode).toBe(400);
  });

  test('returns an empty page for an unused file', async () => {
    const res = await findReferences(rq, 'unused.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      data: [],
      meta: {
        pagination: { page: 1, pageSize: 10, pageCount: 0, total: 0 },
        counts: { total: 0, published: 0, modified: 0, draft: 0, hidden: 0 },
      },
    });
  });

  test('returns one item per document, sorted by status', async () => {
    const res = await findReferences(rq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.meta).toEqual({
      pagination: { page: 1, pageSize: 10, pageCount: 1, total: 6 },
      counts: { total: 6, published: 3, modified: 1, draft: 2, hidden: 0 },
    });
    expect(res.body.data.map(({ status }: any) => status)).toEqual([
      'published',
      'published',
      'published',
      'modified',
      'draft',
      'draft',
    ]);

    expect(byTitle(res, 'Alpha')).toEqual({
      documentId: expect.any(String),
      contentType: { uid: ARTICLE_UID, displayName: 'File refs article' },
      title: 'Alpha',
      status: 'published',
      requiredField: true,
      versions: [
        { locale: 'en', status: 'published' },
        { locale: 'fr', status: 'draft' },
      ],
    });
    expect(byTitle(res, 'Beta')).toMatchObject({ status: 'draft', requiredField: true });
    expect(byTitle(res, 'Gamma')).toMatchObject({ status: 'modified', requiredField: false });
    expect(byTitle(res, 'Delta')).toMatchObject({
      contentType: { uid: NOTE_UID, displayName: 'File refs note' },
      status: 'published',
      versions: [{ locale: null, status: 'published' }],
    });
    expect(byTitle(res, 'Zeta')).toMatchObject({
      status: 'draft',
      versions: [{ locale: 'fr', status: 'draft' }],
    });
  });

  test('counts the documents the user cannot read as hidden, and drops unreadable locales', async () => {
    const res = await findReferences(enOnlyRq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.meta.counts).toEqual({
      total: 6,
      published: 2,
      modified: 1,
      draft: 1,
      hidden: 2,
    });
    expect(res.body.data.map(({ title }: any) => title).sort()).toEqual([
      'Alpha',
      'Beta',
      'Delta',
      'Gamma',
    ]);
    expect(byTitle(res, 'Alpha').versions).toEqual([{ locale: 'en', status: 'published' }]);
  });

  test('applies the conditions of the read permission, like the Content Manager', async () => {
    const res = await findReferences(ownArticlesRq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.data.map(({ title }: any) => title)).toEqual(['Beta']);
    expect(res.body.meta.counts).toEqual({
      total: 6,
      published: 0,
      modified: 0,
      draft: 1,
      hidden: 5,
    });
  });

  test('returns no title when the user cannot read the main field', async () => {
    const res = await findReferences(noTitleRq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(4);
    expect(res.body.data.every(({ title }: any) => title === null)).toBe(true);
    expect(res.body.meta.counts.hidden).toBe(2);

    const search = await findReferences(noTitleRq, 'shared.jpg', { search: 'Alpha' });

    expect(search.body.data).toEqual([]);
  });

  test('leaves out the references through a field the user cannot read', async () => {
    const res = await findReferences(noCoverRq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    // Zeta only uses the file as its cover
    expect(res.body.meta.counts).toEqual({
      total: 6,
      published: 0,
      modified: 1,
      draft: 2,
      hidden: 3,
    });
    // Alpha uses it as its en cover and in its fr gallery, which is not required, so only the fr
    // version and its title are left
    expect(byTitle(res, 'Alpha fr')).toMatchObject({
      status: 'draft',
      requiredField: false,
      versions: [{ locale: 'fr', status: 'draft' }],
    });
    expect(byTitle(res, 'Beta')).toMatchObject({ requiredField: true });
    expect(byTitle(res, 'Zeta')).toBeUndefined();
  });

  test("reads with the permissions of an admin token, not its super admin owner's", async () => {
    const res = await findReferences(uploadOnlyTokenRq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.counts).toEqual({
      total: 6,
      published: 0,
      modified: 0,
      draft: 0,
      hidden: 6,
    });
  });

  test('applies the locales of an admin token', async () => {
    const res = await findReferences(enOnlyTokenRq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.meta.counts).toEqual({
      total: 6,
      published: 1,
      modified: 1,
      draft: 1,
      hidden: 3,
    });
    expect(byTitle(res, 'Alpha').versions).toEqual([{ locale: 'en', status: 'published' }]);
  });

  test('filters by status without changing the counts', async () => {
    const res = await findReferences(rq, 'shared.jpg', { status: 'draft' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.map(({ title }: any) => title).sort()).toEqual(['Beta', 'Zeta']);
    expect(res.body.meta.pagination.total).toBe(2);
    expect(res.body.meta.counts.total).toBe(6);
  });

  test('searches the title, case-insensitively', async () => {
    const res = await findReferences(rq, 'shared.jpg', { search: 'ALP' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.map(({ title }: any) => title)).toEqual(['Alpha']);
    expect(res.body.meta.pagination.total).toBe(1);
    expect(res.body.meta.counts.total).toBe(6);
  });

  test('paginates the filtered documents', async () => {
    const all = await findReferences(rq, 'shared.jpg');
    const res = await findReferences(rq, 'shared.jpg', { page: 2, pageSize: 4 });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual(all.body.data.slice(4));
    expect(res.body.meta.pagination).toEqual({ page: 2, pageSize: 4, pageCount: 2, total: 6 });
  });
});
