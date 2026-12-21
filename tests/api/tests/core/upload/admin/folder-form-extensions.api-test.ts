import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq, type RqResponse } from '../utils/upload-files';

const FOLDER_UID = 'plugin::upload.folder';
const FILE_UID = 'plugin::upload.file';

const prefix = 'folder_form_ext';

const ownerRole = {
  name: `${prefix}_owner`,
  code: 'folder-form-owner',
  description: 'Own files only',
  permissions: [
    {
      action: 'plugin::upload.read',
      subject: null,
      conditions: ['admin::is-creator'],
      properties: {},
    },
    { action: 'plugin::upload.assets.create', subject: null, conditions: [], properties: {} },
  ],
};

const owner = {
  firstname: 'folder-form',
  lastname: 'owner',
  email: `${prefix}_owner@strapi.io`,
  password: 'FolderFormOwner1!',
  roles: [ownerRole.code],
};

/** What the server script's steps saw (`server/folder-form-extensions.js`). */
interface PluginCalls {
  copyOf: Array<{ value?: unknown }>;
  afterSave: Array<{ values: unknown; entityId: Data.ID }>;
  validated: Array<{
    values: unknown;
    entityId: Data.ID | null;
    userId: Data.ID;
    canRead: boolean;
  }>;
  steps: string[];
}

let ctx: TestApp;
let rq: Rq;
let folderId: Data.ID;
let originalId: Data.ID;

const pluginCalls = () => runInServer<PluginCalls>(ctx.server, 'folder-form-extensions', 'calls');
const resetPluginCalls = () => runInServer(ctx.server, 'folder-form-extensions', 'reset');
// The copyOf of each upload to `POST /upload/files`, `undefined` when it sent none
const copyOfRequests = async () => (await pluginCalls()).copyOf.map(({ value }) => value);

const createFolder = (body: unknown) => rq({ method: 'POST', url: '/upload/folders', body });
const updateFolder = (id: Data.ID | string, body: unknown) =>
  rq({ method: 'PUT', url: `/upload/folders/${id}`, body });
const uploadFile = (fileInfo: unknown, request: Rq = rq) =>
  request({
    method: 'POST',
    url: '/upload/files',
    formData: { files: fixture('rec.jpg'), fileInfo: JSON.stringify(fileInfo) },
  });
const findFolders = (name: string) =>
  queryDb<unknown[]>(ctx.server, FOLDER_UID, 'findMany', {
    where: { name: { $startsWith: name } },
  });
const deleteFolders = (where: Record<string, unknown>) =>
  queryDb(ctx.server, FOLDER_UID, 'deleteMany', { where });
const countFiles = () => queryDb<number>(ctx.server, FILE_UID, 'count', {});

const fieldErrors = (res: RqResponse) =>
  res.body.error?.details?.errors?.map((e: { path: string[]; message: string }) => [
    e.path,
    e.message,
  ]);

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-folder-form-extensions',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/folder-form-extensions.js'));
    },
    seed: {
      adminRoles: [ownerRole],
      adminUsers: [SUPER_ADMIN, owner],
    },
  });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

  const folder = await createFolder({ name: `${prefix}_target`, parent: null });
  expect(folder.status).toBe(201);
  folderId = folder.body.data.id;

  const original = await uploadFile({ name: `${prefix}_original.jpg` });
  expect(original.status).toBe(201);
  originalId = original.body.id;
});

afterAll(stopAllServers);

describe('Upload folder form extensions and copies (api)', () => {
  // Develop's answers without plugins, and the ones this change makes on purpose
  describe('without plugins', () => {
    const unspecified = 'this field has unspecified keys: plugins';

    test.each([
      // [case, plugins, develop's answer, answer now]
      ['no plugins key', undefined, [201], [201]],
      ['plugins null', null, [400, unspecified], [201]],
      ['plugins {}', {}, [400, unspecified], [201]],
      ['an unknown plugin', { x: 1 }, [400, unspecified], [400, 'Invalid key plugins.x']],
      ['plugins a string', 'x', [400, unspecified], [400, 'plugins must be an object']],
      ['plugins an array', [], [400, unspecified], [400, 'plugins must be an object']],
    ])('create and update with %s', async (_case, plugins, _develop, [status, message]) => {
      const create = await createFolder({ name: `${prefix}_matrix`, parent: null, plugins });
      const update = await updateFolder(folderId, { name: `${prefix}_target`, plugins });

      expect([create.status, create.body.error?.message]).toEqual([
        status === 201 ? 201 : 400,
        message,
      ]);
      expect([update.status, update.body.error?.message]).toEqual([
        status === 201 ? 200 : 400,
        message,
      ]);

      await deleteFolders({ name: `${prefix}_matrix` });
    });

    test.each([
      ['name with a slash', { name: 'a/b', parent: null }, 'name cannot contain slashes'],
      ['no name', { parent: null }, 'name is a required field'],
      ['a missing parent', { name: `${prefix}_x`, parent: 999999 }, 'parent folder does not exist'],
      [
        'an unknown key',
        { name: `${prefix}_x`, extra: 1 },
        'this field has unspecified keys: extra',
      ],
    ])('create still refuses %s as on develop', async (_case, body, message) => {
      const res = await createFolder(body);

      expect([res.status, res.body.error?.message]).toEqual([400, message]);
    });

    test.each(['999999', 'abc', '7e0', '0x0A', '-1'])(
      'update of folder %s answers 404, also with a body core refuses (develop: 400)',
      async (id) => {
        const ok = await updateFolder(id, { name: `${prefix}_ghost` });
        const refused = await updateFolder(id, { name: 'a/b' });

        expect([ok.status, ok.body.error?.message]).toEqual([404, 'folder not found']);
        expect([refused.status, refused.body.error?.message]).toEqual([404, 'folder not found']);
      }
    );
  });

  describe('Save as copy', () => {
    beforeEach(resetPluginCalls);

    test.each<[string, { copyOf?: string | null }]>([
      ['no copyOf', {}],
      ['copyOf null', { copyOf: null }],
      ['the copied file id', { copyOf: 'original' }],
      ['the copied file id as a string', { copyOf: 'original-string' }],
    ])('saves the copy as without it, with %s', async (_case, extra) => {
      const copyOf = { original: originalId, 'original-string': String(originalId) }[
        String(extra.copyOf)
      ];
      const fileInfo: { name: string; caption: string; copyOf?: unknown } = {
        name: `${prefix}_copy.jpg`,
        caption: 'A caption',
        ...('copyOf' in extra ? { copyOf: copyOf ?? null } : {}),
      };

      const res = await uploadFile(fileInfo);

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: `${prefix}_copy.jpg`, caption: 'A caption' });
      expect(res.body).not.toHaveProperty('copyOf');
      expect(await copyOfRequests()).toContainEqual(fileInfo.copyOf);
    });

    test.each([
      ['a missing file', 999999, 'FileToCopyNotFound'],
      ['not an integer', 'abc', 'FileToCopyNotFound'],
      ['an exponent', '7e0', 'FileToCopyNotFound'],
      ['a hexadecimal', '0x0A', 'FileToCopyNotFound'],
      [
        'a negative id',
        -1,
        'fileInfo.copyOf must be a `strapiID` type, but the final value was: `-1`.',
      ],
    ])('refuses %s, saves nothing (develop: saved the copy)', async (_case, copyOf, message) => {
      const before = await countFiles();

      const res = await uploadFile({ name: `${prefix}_bad_copy.jpg`, copyOf });

      expect([res.status, res.body.error?.message]).toEqual([400, message]);
      expect(fieldErrors(res)).toEqual([[['fileInfo', 'copyOf'], message]]);
      expect(await countFiles()).toBe(before);
      expect(await copyOfRequests()).toEqual([]);
    });

    describe('with read limited to own files', () => {
      let rqOwner: Rq;

      beforeAll(async () => {
        rqOwner = asRq(await createAdminClient(ctx.server, owner));
      });

      test('refuses a copy of a file the user cannot read, saves nothing (develop: saved it)', async () => {
        const before = await countFiles();

        const res = await uploadFile(
          { name: `${prefix}_foreign_copy.jpg`, copyOf: originalId },
          rqOwner
        );

        expect([res.status, res.body.error?.message]).toEqual([403, 'Forbidden']);
        expect(await countFiles()).toBe(before);
        expect(await copyOfRequests()).toEqual([]);
      });

      test('saves a copy of a file the user created', async () => {
        const own = await uploadFile({ name: `${prefix}_own.jpg` }, rqOwner);
        expect(own.status).toBe(201);
        await resetPluginCalls();

        const res = await uploadFile(
          { name: `${prefix}_own_copy.jpg`, copyOf: own.body.id },
          rqOwner
        );

        expect(res.status).toBe(201);
        expect(await copyOfRequests()).toContainEqual(own.body.id);
      });
    });
  });

  describe('with a plugin', () => {
    beforeAll(async () => {
      await runInServer(ctx.server, 'folder-form-extensions', 'registerSpaces');
    });

    beforeEach(async () => {
      // Runs the plugin steps too, so before the calls are reset
      await updateFolder(folderId, { name: `${prefix}_target` });
      await resetPluginCalls();
    });

    test('runs beforeSave before the insert, where a beforeCreate lifecycle can add a value', async () => {
      const res = await createFolder({
        name: `${prefix}_stamp`,
        parent: null,
        plugins: { spaces: { space: 'stamped' } },
      });

      const calls = await pluginCalls();
      expect(res.status).toBe(201);
      expect(calls.steps).toEqual(['beforeSave', 'beforeCreate']);
      expect(res.body.data.name).toBe(`${prefix}_stamp_stamped`);
      expect(calls.afterSave).toHaveLength(1);
    });

    const routes = [
      {
        route: 'create',
        send: (plugins: unknown, body = {}) =>
          createFolder({ name: `${prefix}_new`, parent: null, ...body, plugins }),
        savedName: `${prefix}_new`,
        okStatus: 201,
      },
      {
        route: 'update',
        send: (plugins: unknown, body = {}) =>
          updateFolder(folderId, { name: `${prefix}_renamed`, ...body, plugins }),
        savedName: `${prefix}_renamed`,
        okStatus: 200,
      },
    ];

    afterEach(async () => {
      await deleteFolders({ name: `${prefix}_new` });
      await deleteFolders({ name: { $startsWith: `${prefix}_sub` } });
    });

    test.each(routes)(
      '$route saves the folder and gives the plugin its checked value and id',
      async ({ route, send, savedName, okStatus }) => {
        const res = await send({ spaces: { space: 'france' } });

        const calls = await pluginCalls();
        expect(res.status).toBe(okStatus);
        expect(res.body.data).toMatchObject({ name: savedName });
        expect(res.body.data).not.toHaveProperty('plugins');
        expect(calls.validated).toContainEqual({
          values: { space: 'france' },
          entityId: route === 'create' ? null : folderId,
          userId: expect.any(Number),
          canRead: true,
        });
        expect(calls.afterSave).toContainEqual(
          expect.objectContaining({ values: { space: 'france' }, entityId: res.body.data.id })
        );
      }
    );

    test.each(routes)(
      '$route refuses what the plugin refuses at its field, and saves nothing',
      async ({ send, savedName }) => {
        const schema = await send({ spaces: { space: '' } });
        const refused = await send({ spaces: { space: 'forbidden' } });

        expect(schema.status).toBe(400);
        expect(fieldErrors(schema)).toEqual([
          [['plugins', 'spaces', 'space'], 'Too small: expected string to have >=1 characters'],
        ]);
        expect(refused.status).toBe(400);
        expect(fieldErrors(refused)).toEqual([
          [['plugins', 'spaces'], 'This space is not allowed'],
        ]);
        expect(await findFolders(savedName)).toEqual([]);
        expect((await pluginCalls()).afterSave).toEqual([]);
      }
    );

    test.each(routes)(
      '$route refuses in beforeSave with the parent folder, under the plugin field',
      async ({ send, savedName }) => {
        const res = await send({ spaces: { space: 'not-in-parent' } }, { parent: folderId });

        expect(res.status).toBe(400);
        expect(fieldErrors(res)).toEqual([
          [['plugins', 'spaces', 'space'], 'Inherited from the parent folder'],
        ]);
        expect(await findFolders(savedName)).toEqual([]);
      }
    );

    test.each(routes)(
      '$route checks the core values a plugin returns as core does',
      async ({ send }) => {
        const res = await send({ spaces: { space: 'bad-name' } });

        expect(res.status).toBe(400);
        expect(fieldErrors(res)).toEqual([[['name'], 'name cannot contain slashes']]);
      }
    );

    test.each(routes)('$route refuses an unknown plugin key', async ({ send, savedName }) => {
      const res = await send({ spaces: { space: 'france' }, other: {} });

      expect(res.status).toBe(400);
      expect(fieldErrors(res)).toEqual([[['plugins', 'other'], 'Invalid key plugins.other']]);
      expect(await findFolders(savedName)).toEqual([]);
    });

    test('a failure after the create answers 500 and deletes the new folder', async () => {
      await runInServer(ctx.server, 'folder-form-extensions', 'failNextAfterSave', {
        message: 'Plugin save failed',
      });

      const res = await createFolder({
        name: `${prefix}_new`,
        parent: null,
        plugins: { spaces: { space: 'france' } },
      });

      expect(res.status).toBe(500);
      expect(await findFolders(`${prefix}_new`)).toEqual([]);
    });

    test('a failure after the update answers 500 and keeps the renamed folder', async () => {
      await runInServer(ctx.server, 'folder-form-extensions', 'failNextAfterSave', {
        message: 'Plugin save failed',
      });

      const res = await updateFolder(folderId, {
        name: `${prefix}_renamed`,
        plugins: { spaces: { space: 'france' } },
      });

      expect(res.status).toBe(500);
      expect(await findFolders(`${prefix}_renamed`)).toHaveLength(1);
    });

    test('runs the plugin check also without values, as on the other forms', async () => {
      const res = await createFolder({ name: `${prefix}_sub`, parent: folderId });

      expect(res.status).toBe(201);
      expect((await pluginCalls()).validated).toContainEqual(
        expect.objectContaining({ values: null })
      );
    });
  });
});
