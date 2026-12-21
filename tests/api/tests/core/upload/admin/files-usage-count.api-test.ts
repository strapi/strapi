import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type AdminPermission,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

/**
 * `POST /upload/files/usage-count`, gated by the `unstableMediaLibraryAssetUsage` future flag: how
 * many documents use a selection of files and folders, whatever the user can read. How references
 * are resolved (components, dynamic zones, statuses) is covered by `../asset-references.api-test.ts`.
 */
const FUTURE_FLAG = 'features.future.unstableMediaLibraryAssetUsage';
const ARTICLE_UID: UID.ContentType = 'api::usage-count-article.usage-count-article';
const NOTE_UID: UID.ContentType = 'api::usage-count-note.usage-count-note';
const SECRET_UID: UID.ContentType = 'api::usage-count-secret.usage-count-secret';
const SEO_UID: UID.Component = 'default.usage-count-seo';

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
  // Can't read any entry in the Content Manager
  uploadOnly: restricted('usage-count-upload-only', [UPLOAD_READ]),
  // Can only read the files they uploaded, like the default Author role
  owner: restricted('usage-count-owner', [
    { ...UPLOAD_READ, conditions: ['admin::is-creator'] },
    { ...UPLOAD_READ, action: 'plugin::upload.assets.create' },
  ]),
  noUpload: restricted('usage-count-no-upload', [
    {
      action: 'plugin::content-manager.explorer.read',
      subject: ARTICLE_UID,
      properties: {},
      conditions: [],
    },
  ]),
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-files-usage-count',
    scaffold(app) {
      scaffoldComponent(app, {
        uid: SEO_UID,
        displayName: 'usage-count-seo',
        attributes: {
          image: { type: 'media', multiple: false, required: true },
        },
      });
      scaffoldContentType(app, {
        singularName: 'usage-count-article',
        pluralName: 'usage-count-articles',
        displayName: 'Usage count article',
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
        singularName: 'usage-count-note',
        pluralName: 'usage-count-notes',
        displayName: 'Usage count note',
        draftAndPublish: false,
        attributes: {
          title: { type: 'string' },
          attachment: { type: 'media', multiple: false },
        },
      });
      scaffoldContentType(app, {
        singularName: 'usage-count-secret',
        pluralName: 'usage-count-secrets',
        displayName: 'Usage count secret',
        draftAndPublish: false,
        attributes: {
          title: { type: 'string' },
          attachment: { type: 'media', multiple: false },
        },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/files-usage-count.js'));
    },
    seed: {
      locales: [{ code: 'fr', name: 'French (fr)' }],
      adminRoles: Object.values(USERS).map(({ role }) => role),
      adminUsers: [SUPER_ADMIN, ...Object.values(USERS).map(({ user }) => user)],
    },
  });
});

afterAll(stopAllServers);

describe('Upload admin API - files usage count', () => {
  let rq: Rq;
  let uploadOnlyRq: Rq;
  let ownerRq: Rq;
  let noUploadRq: Rq;

  // file name -> file id
  const files: Record<string, Data.ID> = {};
  // folder name -> folder id
  const folders: Record<string, Data.ID> = {};

  const setFutureFlag = (value: boolean) =>
    runInServer(ctx.server, 'files-usage-count', 'setConfig', { path: FUTURE_FLAG, value });

  const createFolder = async (name: string, parent: string | null = null) => {
    const res = await rq({
      method: 'POST',
      url: '/upload/folders',
      body: { name, parent: parent ? folders[parent] : null },
    });
    expect(res.statusCode).toBe(201);

    folders[name] = res.body.data.id;
  };

  const upload = async (name: string, folder: string | null = null, request = rq) => {
    const res = await request({
      method: 'POST',
      url: '/upload',
      formData: {
        files: fixture('rec.jpg'),
        fileInfo: JSON.stringify({ name, folder: folder ? folders[folder] : null }),
      },
    });
    expect(res.statusCode).toBe(201);

    files[name] = res.body[0].id;
  };

  const countUsage = (
    request: Rq,
    { files: fileNames = [], folders: folderNames = [] }: { files?: string[]; folders?: string[] }
  ) =>
    request({
      method: 'POST',
      url: '/upload/files/usage-count',
      body: {
        fileIds: fileNames.map((name) => files[name]),
        folderIds: folderNames.map((name) => folders[name]),
      },
    });

  const usage = (name: string, documents: number) => ({ id: files[name], name, documents });

  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    uploadOnlyRq = asRq(await createAdminClient(ctx.server, USERS.uploadOnly.user));
    ownerRq = asRq(await createAdminClient(ctx.server, USERS.owner.user));
    noUploadRq = asRq(await createAdminClient(ctx.server, USERS.noUpload.user));

    await setFutureFlag(true);

    // /a (a1, /a/b (b1, b2)), /empty (e1), /owned (owned), /mixed (/mixed/sub (mine, theirs))
    await createFolder('a');
    await createFolder('b', 'a');
    await createFolder('empty');
    await createFolder('owned');
    await createFolder('mixed');
    await createFolder('sub', 'mixed');

    for (const name of ['shared.jpg', 'unused.jpg', 'other.jpg', 'seo.jpg', 'filler.jpg']) {
      await upload(name);
    }
    await upload('late.jpg');
    await upload('a1.jpg', 'a');
    await upload('b1.jpg', 'b');
    await upload('b2.jpg', 'b');
    await upload('e1.jpg', 'empty');
    await upload('owned.jpg', 'owned', ownerRq);
    await upload('mine.jpg', 'sub', ownerRq);
    await upload('theirs.jpg', 'sub');

    // Alpha: published in en with the file in its required cover, and a fr draft using it in its
    // gallery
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

    // Beta: a draft, with one file in its required cover and another in the required field of a
    // component
    await documents(ctx.server, ARTICLE_UID, 'create', {
      locale: 'en',
      data: { title: 'Beta', cover: files['other.jpg'], seo: { image: files['seo.jpg'] } },
    });

    // Gamma: no draft and publish, so always published
    await documents(ctx.server, NOTE_UID, 'create', {
      data: { title: 'Gamma', attachment: files['shared.jpg'] },
    });

    // Zeta: published without the file, which only its draft uses afterwards
    const zeta = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      ARTICLE_UID,
      'create',
      { locale: 'en', data: { title: 'Zeta', cover: files['filler.jpg'] } }
    );
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: zeta.documentId,
      locale: 'en',
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId: zeta.documentId,
      locale: 'en',
      data: { gallery: [files['late.jpg']] },
    });

    // Delta: a draft using the files of /a and /a/b
    await documents(ctx.server, ARTICLE_UID, 'create', {
      locale: 'en',
      data: { title: 'Delta', cover: files['b1.jpg'], gallery: [files['a1.jpg']] },
    });

    await documents(ctx.server, SECRET_UID, 'create', {
      data: { title: 'Epsilon', attachment: files['a1.jpg'] },
    });

    await documents(ctx.server, SECRET_UID, 'create', {
      data: { title: 'Eta', attachment: files['owned.jpg'] },
    });
  });

  test('returns 404 when the future flag is off', async () => {
    await setFutureFlag(false);

    try {
      const res = await countUsage(rq, { files: ['shared.jpg'] });

      expect(res.statusCode).toBe(404);
    } finally {
      await setFutureFlag(true);
    }
  });

  test('returns 403 to a user without the upload read permission', async () => {
    const res = await countUsage(noUploadRq, { files: ['shared.jpg'] });

    expect(res.statusCode).toBe(403);
    expect(res.body.error.name).toBe('PolicyError');
  });

  test('returns 400 listing the files and folders that do not exist', async () => {
    const res = await rq({
      method: 'POST',
      url: '/upload/files/usage-count',
      body: { fileIds: [files['shared.jpg'], 999999], folderIds: [folders.a, 999998] },
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      data: null,
      error: {
        status: 400,
        name: 'ValidationError',
        message: "Some files or folders don't exist",
        details: { unknownFileIds: [999999], unknownFolderIds: [999998] },
      },
    });
  });

  test.each([{ fileIds: ['abc'] }, { fileIds: [0] }, { folderIds: [1.5] }, { fileIds: 1 }])(
    'returns 400 for the body %j',
    async (body) => {
      const res = await rq({ method: 'POST', url: '/upload/files/usage-count', body });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.name).toBe('ValidationError');
    }
  );

  test.each([
    { fileIds: Array.from({ length: 5001 }, (_, index) => index + 1) },
    { folderIds: Array.from({ length: 501 }, (_, index) => index + 1) },
  ])('returns 400 for a selection above the limits', async (body) => {
    const res = await rq({ method: 'POST', url: '/upload/files/usage-count', body });

    expect(res.statusCode).toBe(400);
    expect(res.body.error.name).toBe('ValidationError');
  });

  test('accepts ids sent as strings, like the bulk delete', async () => {
    const res = await rq({
      method: 'POST',
      url: '/upload/files/usage-count',
      body: { fileIds: [String(files['shared.jpg'])], folderIds: [String(folders.a)] },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(
      (await countUsage(rq, { files: ['shared.jpg'], folders: ['a'] })).body
    );
  });

  test('returns zeros for an empty selection', async () => {
    const res = await rq({ method: 'POST', url: '/upload/files/usage-count', body: {} });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      data: { files: [], folders: [] },
      meta: { counts: { assets: 0, usedAssets: 0, total: 0, published: 0, requiredField: 0 } },
    });
  });

  test('counts the documents using a file once, whatever their versions and locales', async () => {
    const res = await countUsage(rq, { files: ['shared.jpg'] });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      data: { files: [usage('shared.jpg', 2)], folders: [] },
      // Alpha (en published, fr draft) and Gamma; only Alpha has it in a required field
      meta: { counts: { assets: 1, usedAssets: 1, total: 2, published: 2, requiredField: 1 } },
    });
  });

  test('returns 0 documents for an unused file', async () => {
    const res = await countUsage(rq, { files: ['unused.jpg'] });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      data: { files: [usage('unused.jpg', 0)], folders: [] },
      meta: { counts: { assets: 1, usedAssets: 0, total: 0, published: 0, requiredField: 0 } },
    });
  });

  test('counts a document using several selected files once', async () => {
    const res = await countUsage(rq, {
      files: ['seo.jpg', 'shared.jpg', 'other.jpg', 'unused.jpg', 'shared.jpg'],
    });

    expect(res.statusCode).toBe(200);
    // Duplicates are dropped, the order of the request is kept
    expect(res.body.data.files).toEqual([
      usage('seo.jpg', 1),
      usage('shared.jpg', 2),
      usage('other.jpg', 1),
      usage('unused.jpg', 0),
    ]);
    // Beta uses seo.jpg and other.jpg
    expect(res.body.meta.counts).toEqual({
      assets: 4,
      usedAssets: 3,
      total: 3,
      published: 2,
      requiredField: 2,
    });
  });

  test('counts as published only the documents with the file in a published version', async () => {
    const res = await countUsage(rq, { files: ['late.jpg'] });

    expect(res.statusCode).toBe(200);
    // Zeta is published, but only its draft uses the file, in a field that isn't required
    expect(res.body.meta.counts).toEqual({
      assets: 1,
      usedAssets: 1,
      total: 1,
      published: 0,
      requiredField: 0,
    });
  });

  test('counts a required media field inside a component', async () => {
    const res = await countUsage(rq, { files: ['seo.jpg'] });

    expect(res.statusCode).toBe(200);
    expect(res.body.meta.counts).toEqual({
      assets: 1,
      usedAssets: 1,
      total: 1,
      published: 0,
      requiredField: 1,
    });
  });

  test('counts the files of a folder and of its subfolders', async () => {
    const res = await countUsage(rq, { folders: ['a'] });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      data: {
        files: [],
        folders: [
          {
            id: folders.a,
            assets: 3,
            // Delta and Epsilon
            documents: 2,
            usedFiles: [usage('a1.jpg', 2), usage('b1.jpg', 1)],
          },
        ],
      },
      // Epsilon is published, Delta uses b1.jpg in its required cover
      meta: { counts: { assets: 3, usedAssets: 2, total: 2, published: 1, requiredField: 1 } },
    });
  });

  test('returns 0 documents for a folder without any used file', async () => {
    const res = await countUsage(rq, { folders: ['empty'] });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      data: { files: [], folders: [{ id: folders.empty, assets: 1, documents: 0, usedFiles: [] }] },
      meta: { counts: { assets: 1, usedAssets: 0, total: 0, published: 0, requiredField: 0 } },
    });
  });

  test('counts a file selected directly and through its folders once', async () => {
    const res = await countUsage(rq, {
      files: ['b1.jpg', 'shared.jpg'],
      folders: ['b', 'a', 'empty'],
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({
      files: [usage('b1.jpg', 1), usage('shared.jpg', 2)],
      folders: [
        { id: folders.b, assets: 2, documents: 1, usedFiles: [usage('b1.jpg', 1)] },
        {
          id: folders.a,
          assets: 3,
          documents: 2,
          usedFiles: [usage('a1.jpg', 2), usage('b1.jpg', 1)],
        },
        { id: folders.empty, assets: 1, documents: 0, usedFiles: [] },
      ],
    });
    // a1, b1, b2, e1 and shared; Alpha, Gamma, Delta and Epsilon
    expect(res.body.meta.counts).toEqual({
      assets: 5,
      usedAssets: 3,
      total: 4,
      published: 3,
      requiredField: 2,
    });
  });

  // Root files uploaded before folders existed (v4.3) have no folder path
  test('counts a file without a folder path along with a folder', async () => {
    const setFolderPath = (folderPath: string | null) =>
      runInServer(ctx.server, 'files-usage-count', 'setFolderPath', {
        id: files['shared.jpg'],
        folderPath,
      });

    await setFolderPath(null);

    try {
      const res = await countUsage(rq, { files: ['shared.jpg'], folders: ['a'] });

      expect(res.statusCode).toBe(200);
      expect(res.body.meta.counts).toMatchObject({ assets: 4, usedAssets: 3 });
    } finally {
      await setFolderPath('/');
    }
  });

  describe('with an upload read permission limited to the files of the user', () => {
    test('counts their own files, directly and through a folder', async () => {
      const res = await countUsage(ownerRq, { files: ['mine.jpg'], folders: ['owned'] });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toEqual({
        files: [usage('mine.jpg', 0)],
        folders: [
          { id: folders.owned, assets: 1, documents: 1, usedFiles: [usage('owned.jpg', 1)] },
        ],
      });
    });

    test.each([
      { selection: { files: ['shared.jpg'] }, reason: 'the file of another user' },
      { selection: { files: ['mine.jpg', 'shared.jpg'] }, reason: 'files of both users' },
      { selection: { folders: ['a'] }, reason: 'a folder of files of another user' },
      { selection: { folders: ['mixed'] }, reason: 'a folder with one in a subfolder' },
      { selection: { files: ['mine.jpg'], folders: ['owned', 'mixed'] }, reason: 'a mix of all' },
    ])('returns 403 for $reason', async ({ selection }) => {
      const res = await countUsage(ownerRq, selection);

      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({
        data: null,
        error: { status: 403, name: 'ForbiddenError', message: 'Forbidden', details: {} },
      });
    });
  });

  test('counts the documents the user cannot read', async () => {
    const selection = { files: ['shared.jpg', 'seo.jpg'], folders: ['a'] };

    const res = await countUsage(uploadOnlyRq, selection);
    const superAdminRes = await countUsage(rq, selection);

    expect(res.statusCode).toBe(200);
    expect(res.body.meta.counts.total).toBe(5);
    expect(res.body).toEqual(superAdminRes.body);
  });
});
