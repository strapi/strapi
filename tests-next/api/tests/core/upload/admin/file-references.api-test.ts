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
  type AdminPermission,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../../helpers';
import { asRq, fixture, type Rq, type RqResponse } from '../utils/upload-files';

/**
 * `GET /upload/files/:id/references`, gated by the `unstableMediaLibraryAssetUsage` future flag:
 * the documents that use a file, as the user is allowed to see them. How references are resolved
 * (components, dynamic zones, statuses) is covered by `../asset-references.api-test.ts`.
 */
const FUTURE_FLAG = 'features.future.unstableMediaLibraryAssetUsage';
const ARTICLE_UID: UID.ContentType = 'api::file-refs-article.file-refs-article';
const NOTE_UID: UID.ContentType = 'api::file-refs-note.file-refs-note';
const SECRET_UID: UID.ContentType = 'api::file-refs-secret.file-refs-secret';
const ORDER_UID: UID.ContentType = 'api::file-refs-order.file-refs-order';
const ACCOUNT_UID: UID.ContentType = 'api::file-refs-account.file-refs-account';
const SEO_UID: UID.Component = 'default.file-refs-seo';

const READ = 'plugin::content-manager.explorer.read';
const UPLOAD_READ: AdminPermission = {
  action: 'plugin::upload.read',
  subject: null,
  properties: {},
  conditions: [],
};

const localized = { pluginOptions: { i18n: { localized: true } } };

/** An admin user with a role of its own, holding only the given permissions */
const restricted = (code: string, permissions: AdminPermission[]) => ({
  role: { name: code, code, permissions },
  user: {
    email: `${code}@strapi.io`,
    password: SUPER_ADMIN.password,
    firstname: code,
    lastname: 'User',
    roles: [code],
  },
});

const USERS = {
  enOnly: restricted('file-refs-en-only', [
    UPLOAD_READ,
    { action: READ, subject: ARTICLE_UID, properties: { locales: ['en'] }, conditions: [] },
    { action: READ, subject: NOTE_UID, properties: {}, conditions: [] },
  ]),
  creatorOnly: restricted('file-refs-creator-only', [
    { ...UPLOAD_READ, conditions: ['admin::is-creator'] },
  ]),
  ownArticles: restricted('file-refs-own-articles', [
    UPLOAD_READ,
    {
      action: READ,
      subject: ARTICLE_UID,
      properties: { locales: ['en', 'fr'] },
      conditions: ['admin::is-creator'],
    },
  ]),
  noTitle: restricted('file-refs-no-title', [
    UPLOAD_READ,
    {
      action: READ,
      subject: ARTICLE_UID,
      properties: { locales: ['en', 'fr'], fields: ['cover', 'gallery', 'seo.image'] },
      conditions: [],
    },
  ]),
  noUpload: restricted('file-refs-no-upload', [
    { action: READ, subject: ARTICLE_UID, properties: { locales: ['en', 'fr'] }, conditions: [] },
  ]),
  noCover: restricted('file-refs-no-cover', [
    UPLOAD_READ,
    {
      action: READ,
      subject: ARTICLE_UID,
      properties: { locales: ['en', 'fr'], fields: ['title', 'gallery', 'seo.image'] },
      conditions: [],
    },
  ]),
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-file-references',
    scaffold(app) {
      scaffoldComponent(app, {
        uid: SEO_UID,
        displayName: 'file-refs-seo',
        attributes: {
          image: { type: 'media', multiple: false, required: true },
        },
      });
      scaffoldContentType(app, {
        singularName: 'file-refs-article',
        pluralName: 'file-refs-articles',
        displayName: 'File refs article',
        draftAndPublish: true,
        ...localized,
        attributes: {
          title: { type: 'string', ...localized },
          cover: { type: 'media', multiple: false, required: true, ...localized },
          gallery: { type: 'media', multiple: true, ...localized },
          seo: { type: 'component', component: SEO_UID, ...localized },
        },
      });
      scaffoldContentType(app, {
        singularName: 'file-refs-note',
        pluralName: 'file-refs-notes',
        displayName: 'File refs note',
        draftAndPublish: false,
        attributes: {
          title: { type: 'string' },
          attachment: { type: 'media', multiple: false },
        },
      });
      scaffoldContentType(app, {
        singularName: 'file-refs-secret',
        pluralName: 'file-refs-secrets',
        displayName: 'File refs secret',
        draftAndPublish: false,
        attributes: {
          title: { type: 'string' },
          attachment: { type: 'media', multiple: false },
        },
      });
      // Its main field is set to each of its non-scalar attributes in turn
      scaffoldContentType(app, {
        singularName: 'file-refs-order',
        pluralName: 'file-refs-orders',
        displayName: 'File refs order',
        draftAndPublish: false,
        attributes: {
          reference: { type: 'string' },
          customer: { type: 'relation', relation: 'manyToOne', target: NOTE_UID },
          photo: { type: 'media', multiple: false },
          details: { type: 'component', component: SEO_UID },
        },
      });
      // Main fields the Content Manager doesn't show (password, hidden) or shows (private)
      scaffoldContentType(app, {
        singularName: 'file-refs-account',
        pluralName: 'file-refs-accounts',
        displayName: 'File refs account',
        draftAndPublish: false,
        config: { attributes: { internalName: { hidden: true } } },
        attributes: {
          name: { type: 'string', private: true },
          secretCode: { type: 'password' },
          internalName: { type: 'string' },
          avatar: { type: 'media', multiple: false },
        },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/file-references.js'));
    },
    seed: {
      locales: [{ code: 'fr', name: 'French (fr)' }],
      adminRoles: Object.values(USERS).map(({ role }) => role),
      adminUsers: [SUPER_ADMIN, ...Object.values(USERS).map(({ user }) => user)],
      apiTokens: [
        {
          kind: 'admin',
          name: 'upload-only',
          owner: SUPER_ADMIN.email,
          permissions: [UPLOAD_READ],
        },
        {
          kind: 'admin',
          name: 'en-only',
          owner: SUPER_ADMIN.email,
          permissions: [
            UPLOAD_READ,
            { action: READ, subject: ARTICLE_UID, properties: { locales: ['en'] }, conditions: [] },
          ],
        },
      ],
    },
  });
});

afterAll(stopAllServers);

describe('Upload admin API - file references', () => {
  let rq: Rq;
  let enOnlyRq: Rq;
  let creatorOnlyRq: Rq;
  let ownArticlesRq: Rq;
  let noTitleRq: Rq;
  let noCoverRq: Rq;
  let noUploadRq: Rq;
  let uploadOnlyTokenRq: Rq;
  let enOnlyTokenRq: Rq;

  // file name -> file id
  const files: Record<string, Data.ID> = {};

  const setFutureFlag = (value: boolean) =>
    runInServer(ctx.server, 'file-references', 'setConfig', { path: FUTURE_FLAG, value });

  const upload = async (name: string) => {
    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData: { files: fixture('rec.jpg'), fileInfo: JSON.stringify({ name }) },
    });
    expect(res.statusCode).toBe(201);

    files[name] = res.body[0].id;
  };

  const findReferences = (request: Rq, name: string, qs: Record<string, unknown> = {}) =>
    request({ method: 'GET', url: `/upload/files/${files[name]}/references`, qs });

  const byTitle = (res: RqResponse, title: string) =>
    res.body.data.find((document: { title: string | null }) => document.title === title);

  const titles = (res: RqResponse) =>
    res.body.data.map(({ title }: { title: string | null }) => title);

  const loginAs = async ({ user }: (typeof USERS)[keyof typeof USERS]) =>
    asRq(await createAdminClient(ctx.server, user));

  const withToken = (name: string) =>
    asRq(
      createClient(ctx.server, {
        token: ctx.seeded.apiTokens.find((token) => token.name === name)!.accessKey,
      })
    );

  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    enOnlyRq = await loginAs(USERS.enOnly);
    creatorOnlyRq = await loginAs(USERS.creatorOnly);
    ownArticlesRq = await loginAs(USERS.ownArticles);
    noTitleRq = await loginAs(USERS.noTitle);
    noCoverRq = await loginAs(USERS.noCover);
    noUploadRq = await loginAs(USERS.noUpload);
    uploadOnlyTokenRq = withToken('upload-only');
    enOnlyTokenRq = withToken('en-only');

    await setFutureFlag(true);

    await upload('filler.jpg');
    await upload('shared.jpg');
    await upload('unused.jpg');
    await upload('order.jpg');
    await upload('account.jpg');

    // Published in en with the file in a required field, and a never published fr draft
    const alpha = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      ARTICLE_UID,
      'create',
      { locale: 'en', data: { title: 'Alpha', cover: files['shared.jpg'] } }
    );
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: alpha.documentId,
      locale: 'en',
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId: alpha.documentId,
      locale: 'fr',
      data: { title: 'Alpha fr', cover: files['filler.jpg'], gallery: [files['shared.jpg']] },
    });

    // A draft using the file in the required field of a component, created by the own-articles user
    const beta = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      ARTICLE_UID,
      'create',
      {
        locale: 'en',
        data: { title: 'Beta', cover: files['filler.jpg'], seo: { image: files['shared.jpg'] } },
      }
    );
    const ownArticlesUser = ctx.seeded.adminUsers.find(
      ({ email }) => email === USERS.ownArticles.user.email
    )!;
    // Beta only has an en draft, so this is its only row
    await queryDb(ctx.server, ARTICLE_UID, 'update', {
      where: { documentId: beta.documentId },
      data: { createdBy: ownArticlesUser.id },
    });

    // Published without the file, which only its draft uses afterwards
    const gamma = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      ARTICLE_UID,
      'create',
      { locale: 'en', data: { title: 'Gamma', cover: files['filler.jpg'] } }
    );
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: gamma.documentId,
      locale: 'en',
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId: gamma.documentId,
      locale: 'en',
      data: { gallery: [files['shared.jpg']] },
    });

    await documents(ctx.server, NOTE_UID, 'create', {
      data: { title: 'Delta', attachment: files['shared.jpg'] },
    });

    await documents(ctx.server, SECRET_UID, 'create', {
      data: { title: 'Epsilon', attachment: files['shared.jpg'] },
    });

    // Only in fr, so the title cannot come from the default locale
    await documents(ctx.server, ARTICLE_UID, 'create', {
      locale: 'fr',
      data: { title: 'Zeta', cover: files['shared.jpg'] },
    });

    await documents(ctx.server, ACCOUNT_UID, 'create', {
      data: {
        name: 'Jane',
        secretCode: 'S3cret-Code',
        internalName: 'internal-jane',
        avatar: files['account.jpg'],
      },
    });

    await documents(ctx.server, ORDER_UID, 'create', {
      data: {
        reference: 'ORD-1',
        photo: files['order.jpg'],
        details: { image: files['filler.jpg'] },
      },
    });
  });

  test('returns 404 when the future flag is off', async () => {
    await setFutureFlag(false);

    try {
      const res = await findReferences(rq, 'shared.jpg');

      expect(res.statusCode).toBe(404);
    } finally {
      await setFutureFlag(true);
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

  test('returns 403 to a user without the upload read permission', async () => {
    const res = await findReferences(noUploadRq, 'shared.jpg');

    expect(res.statusCode).toBe(403);
    expect(res.body.error.name).toBe('PolicyError');
  });

  test.each([0, -1, 'ten'])('returns 400 for pageSize=%s', async (pageSize) => {
    const res = await findReferences(rq, 'shared.jpg', { pageSize });

    expect(res.statusCode).toBe(400);
  });

  // A relation title would need the related entry and its own read permission: left out for now
  test.each([
    ['customer', undefined],
    ['photo', undefined],
    ['details', undefined],
    // The contrast: a scalar main field gives the title
    ['reference', 'ORD-1'],
  ])('takes the title from the main field %s, or the document id', async (mainField, title) => {
    const configurationUrl = `/content-manager/content-types/${ORDER_UID}/configuration`;
    const configuration = await rq({ method: 'GET', url: configurationUrl });
    const { settings } = configuration.body.data.contentType;

    const update = await rq({
      method: 'PUT',
      url: configurationUrl,
      body: { settings: { ...settings, mainField } },
    });
    expect(update.statusCode).toBe(200);

    const res = await findReferences(rq, 'order.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].contentType.uid).toBe(ORDER_UID);
    expect(res.body.data[0].title).toBe(title ?? res.body.data[0].documentId);
  });

  /**
   * The Content Manager refuses these main fields, but keeps one after a schema change turns it
   * into a password or hides it: the stored configuration is edited the same way.
   */
  const setStoredMainField = async (uid: UID.ContentType, mainField: string) => {
    const key = `plugin_content_manager_configuration_content_types::${uid}`;
    const row = await queryDb<{ value: string }>(ctx.server, 'strapi::core-store', 'findOne', {
      where: { key },
    });
    const configuration = JSON.parse(row.value);
    configuration.settings.mainField = mainField;

    await queryDb(ctx.server, 'strapi::core-store', 'update', {
      where: { key },
      data: { value: JSON.stringify(configuration) },
    });
  };

  test.each([
    ['a password', 'secretCode', undefined],
    ['hidden from the admin', 'internalName', undefined],
    // The Content Manager shows private fields to admins: only the Content API hides them
    ['private', 'name', 'Jane'],
  ])('handles a main field that is %s', async (_, mainField, title) => {
    await setStoredMainField(ACCOUNT_UID, mainField);

    const res = await findReferences(rq, 'account.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].title).toBe(title ?? res.body.data[0].documentId);
    // Neither the password, its hash, nor the hidden value appear anywhere
    expect(JSON.stringify(res.body)).not.toMatch(/S3cret-Code|\$2[aby]\$|internal-jane/);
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
    expect(res.body.data.map(({ status }: { status: string }) => status)).toEqual([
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
    expect(titles(res).sort()).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma']);
    expect(byTitle(res, 'Alpha').versions).toEqual([{ locale: 'en', status: 'published' }]);
  });

  test('applies the conditions of the read permission, like the Content Manager', async () => {
    const res = await findReferences(ownArticlesRq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    expect(titles(res)).toEqual(['Beta']);
    expect(res.body.meta.counts).toEqual({
      total: 6,
      published: 0,
      modified: 0,
      draft: 1,
      hidden: 5,
    });
  });

  test('falls back to the document id when the user cannot read the main field', async () => {
    const res = await findReferences(noTitleRq, 'shared.jpg');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(4);
    for (const document of res.body.data) {
      expect(document.title).toBe(document.documentId);
    }
    expect(res.body.meta.counts.hidden).toBe(2);

    const search = await findReferences(noTitleRq, 'shared.jpg', { search: 'Alpha' });

    expect(search.body.data).toEqual([]);

    // The search matches the title as shown, so the document id
    const { documentId } = res.body.data[0];
    const byDocumentId = await findReferences(noTitleRq, 'shared.jpg', {
      search: documentId.slice(0, 12).toUpperCase(),
    });

    expect(
      byDocumentId.body.data.map((document: { documentId: string }) => document.documentId)
    ).toEqual([documentId]);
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
    expect(titles(res).sort()).toEqual(['Beta', 'Zeta']);
    expect(res.body.meta.pagination.total).toBe(2);
    expect(res.body.meta.counts.total).toBe(6);
  });

  test('searches the title, case-insensitively', async () => {
    const res = await findReferences(rq, 'shared.jpg', { search: 'ALP' });

    expect(res.statusCode).toBe(200);
    expect(titles(res)).toEqual(['Alpha']);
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
