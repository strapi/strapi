import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq, type RqResponse } from '../utils/upload-files';

const FILE_UID = 'plugin::upload.file';

const prefix = 'file_form_ext';

const readerRole = {
  name: `${prefix}_reader`,
  code: 'file-form-reader',
  description: 'Reads files, changes none',
  permissions: [{ action: 'plugin::upload.read', subject: null, conditions: [], properties: {} }],
};

const reader = {
  firstname: 'file-form',
  lastname: 'reader',
  email: `${prefix}_reader@strapi.io`,
  password: 'FileFormReader1!',
  roles: [readerRole.code],
};

/** What the server script's steps saw (`server/file-form-extensions.js`). */
interface PluginCalls {
  validated: Array<{
    values: unknown;
    entityId: Data.ID | null;
    userId: Data.ID;
    canUpdate: boolean;
  }>;
  beforeSave: Array<{ values: unknown; fileInfo: unknown }>;
  afterSave: Array<{ values: unknown; entityId: Data.ID }>;
}

let ctx: TestApp;
let rq: Rq;
let fileId: Data.ID;
let folderId: Data.ID;

const pluginCalls = () => runInServer<PluginCalls>(ctx.server, 'file-form-extensions', 'calls');
const resetPluginCalls = () => runInServer(ctx.server, 'file-form-extensions', 'reset');

/** As the asset details drawer sends it: multipart, with `fileInfo` and `plugins` as JSON */
const updateMultipart = (
  id: Data.ID | string,
  fileInfo: unknown,
  plugins?: unknown,
  request = rq
) =>
  request({
    method: 'PUT',
    url: `/upload/files/${id}`,
    formData: {
      fileInfo: JSON.stringify(fileInfo),
      ...(plugins === undefined ? {} : { plugins: JSON.stringify(plugins) }),
    },
  });

const updateJson = (id: Data.ID | string, fileInfo: unknown, plugins?: unknown) =>
  rq({
    method: 'PUT',
    url: `/upload/files/${id}`,
    body: { fileInfo, ...(plugins === undefined ? {} : { plugins }) },
  });

const findFile = (id: Data.ID) =>
  queryDb<{ name: string; caption: string | null } | null>(ctx.server, FILE_UID, 'findOne', {
    where: { id },
  });

const fieldErrors = (res: RqResponse) =>
  res.body.error?.details?.errors?.map((e: { path: string[]; message: string }) => [
    e.path,
    e.message,
  ]);

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-file-form-extensions',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/file-form-extensions.js'));
    },
    seed: {
      adminRoles: [readerRole],
      adminUsers: [SUPER_ADMIN, reader],
    },
  });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

  const folder = await rq({
    method: 'POST',
    url: '/upload/folders',
    body: { name: `${prefix}_folder`, parent: null },
  });
  expect(folder.status).toBe(201);
  folderId = folder.body.data.id;

  const file = await rq({
    method: 'POST',
    url: '/upload/files',
    formData: { files: fixture('rec.jpg'), fileInfo: JSON.stringify({ name: `${prefix}.jpg` }) },
  });
  expect(file.status).toBe(201);
  fileId = file.body.id;
});

afterAll(stopAllServers);

describe('Upload file form extensions (api)', () => {
  // Develop's answers without plugins, and the ones this change makes on purpose
  describe('without plugins', () => {
    test.each([
      // [case, plugins, develop's answer, answer now]
      ['no plugins key', undefined, [200], [200]],
      ['plugins null', null, [200], [200]],
      ['plugins {}', {}, [200], [200]],
      ['an unknown plugin', { x: 1 }, [200], [400, 'Invalid key plugins.x']],
      ['plugins an array', [], [200], [400, 'plugins must be an object']],
    ])(
      'multipart and JSON updates with %s',
      async (_case, plugins, _develop, [status, message]) => {
        const fileInfo = { name: `${prefix}.jpg`, caption: 'Matrix' };

        const multipart = await updateMultipart(fileId, fileInfo, plugins);
        const json = await updateJson(fileId, fileInfo, plugins);

        expect([multipart.status, multipart.body.error?.message]).toEqual([status, message]);
        expect([json.status, json.body.error?.message]).toEqual([status, message]);
      }
    );

    test.each([
      ['a multipart body', 'not json'],
      ['a JSON body', 'x'],
    ])(
      'refuses a plugins string that is not an object in %s (develop: 200)',
      async (_case, raw) => {
        const res = await rq({
          method: 'PUT',
          url: `/upload/files/${fileId}`,
          ...(_case === 'a multipart body'
            ? { formData: { fileInfo: JSON.stringify({ name: `${prefix}.jpg` }), plugins: raw } }
            : { body: { fileInfo: { name: `${prefix}.jpg` }, plugins: raw } }),
        });

        expect([res.status, res.body.error?.message]).toEqual([400, 'plugins must be an object']);
      }
    );

    test('still saves the fileInfo and drops an unknown fileInfo key, as on develop', async () => {
      const res = await updateMultipart(fileId, {
        name: `${prefix}.jpg`,
        caption: 'Kept',
        extra: 1,
      });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: `${prefix}.jpg`, caption: 'Kept' });
      expect(res.body).not.toHaveProperty('extra');
    });

    test('still refuses a folder that does not exist, as on develop', async () => {
      const res = await updateMultipart(fileId, { name: `${prefix}.jpg`, folder: 999999 });

      expect(res.status).toBe(400);
      expect(fieldErrors(res)).toEqual([[['fileInfo', 'folder'], 'the folder does not exist']]);
    });

    test.each(['abc', '7e0', '0x0A', '-1', '2147483648'])(
      'answers 404 for the file id %s',
      async (id) => {
        const res = await updateMultipart(id, { name: `${prefix}_ghost.jpg` });

        expect(res.status).toBe(404);
      }
    );
  });

  describe('with a plugin', () => {
    beforeAll(async () => {
      await runInServer(ctx.server, 'file-form-extensions', 'registerSpaces');
    });

    beforeEach(async () => {
      // The update service keeps the caption on `null`, so reset it to a value
      await updateJson(fileId, { name: `${prefix}.jpg`, caption: 'Before', folder: null });
      await resetPluginCalls();
    });

    const routes = [
      ['multipart', updateMultipart],
      ['JSON', updateJson],
    ] as const;

    test.each(routes)(
      'a %s update saves the file and gives the plugin its checked value, the id and the folder',
      async (_case, update) => {
        const res = await update(
          fileId,
          { name: `${prefix}.jpg`, caption: 'France', folder: folderId },
          { spaces: { space: 'france' } }
        );

        const calls = await pluginCalls();
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ caption: 'France' });
        expect(res.body).not.toHaveProperty('plugins');
        expect(calls.validated).toEqual([
          {
            values: { space: 'france' },
            entityId: fileId,
            userId: expect.any(Number),
            canUpdate: true,
          },
        ]);
        expect(calls.beforeSave).toEqual([
          {
            values: { space: 'france' },
            fileInfo: { name: `${prefix}.jpg`, caption: 'France', folder: folderId },
          },
        ]);
        expect(calls.afterSave).toEqual([{ values: { space: 'france' }, entityId: fileId }]);
      }
    );

    test('refuses what the plugin refuses at its field, and changes nothing', async () => {
      const schema = await updateMultipart(
        fileId,
        { name: `${prefix}.jpg`, caption: 'Refused' },
        { spaces: { space: '' } }
      );
      const refused = await updateMultipart(
        fileId,
        { name: `${prefix}.jpg`, caption: 'Refused' },
        { spaces: { space: 'forbidden' } }
      );

      expect(schema.status).toBe(400);
      expect(fieldErrors(schema)).toEqual([
        [['plugins', 'spaces', 'space'], 'Too small: expected string to have >=1 characters'],
      ]);
      expect(refused.status).toBe(400);
      expect(fieldErrors(refused)).toEqual([[['plugins', 'spaces'], 'This space is not allowed']]);
      expect((await findFile(fileId))?.caption).toBe('Before');
      expect((await pluginCalls()).afterSave).toEqual([]);
    });

    test('refuses in beforeSave with the folder the file is saved in, under the plugin field', async () => {
      const res = await updateMultipart(
        fileId,
        { name: `${prefix}.jpg`, caption: 'Refused', folder: folderId },
        { spaces: { space: 'not-in-folder' } }
      );

      expect(res.status).toBe(400);
      expect(fieldErrors(res)).toEqual([[['plugins', 'spaces', 'space'], 'Set by the folder']]);
      expect((await findFile(fileId))?.caption).toBe('Before');
    });

    test.each(routes)(
      'a %s update without a folder gives beforeSave the folder the file stays in',
      async (_case, update) => {
        await updateJson(fileId, { name: `${prefix}.jpg`, folder: folderId });
        await resetPluginCalls();

        const res = await update(
          fileId,
          { name: `${prefix}.jpg`, caption: 'Refused' },
          { spaces: { space: 'not-in-folder' } }
        );

        expect(res.status).toBe(400);
        expect(fieldErrors(res)).toEqual([[['plugins', 'spaces', 'space'], 'Set by the folder']]);
        expect((await pluginCalls()).beforeSave).toEqual([
          {
            values: { space: 'not-in-folder' },
            fileInfo: { name: `${prefix}.jpg`, caption: 'Refused', folder: folderId },
          },
        ]);
        expect((await findFile(fileId))?.caption).toBe('Before');
      }
    );

    test('checks the core values a plugin returns as core does', async () => {
      const res = await updateMultipart(
        fileId,
        { name: `${prefix}.jpg` },
        { spaces: { space: 'missing-folder' } }
      );

      expect(res.status).toBe(400);
      expect(fieldErrors(res)).toEqual([[['fileInfo', 'folder'], 'the folder does not exist']]);
    });

    test('refuses an unknown plugin key', async () => {
      const res = await updateMultipart(
        fileId,
        { name: `${prefix}.jpg`, caption: 'Refused' },
        { spaces: { space: 'france' }, other: {} }
      );

      expect(res.status).toBe(400);
      expect(fieldErrors(res)).toEqual([[['plugins', 'other'], 'Invalid key plugins.other']]);
      expect((await findFile(fileId))?.caption).toBe('Before');
    });

    test('a failure after the update answers 500 and keeps the update', async () => {
      await runInServer(ctx.server, 'file-form-extensions', 'failNextAfterSave', {
        message: 'Plugin save failed',
      });

      const res = await updateMultipart(
        fileId,
        { name: `${prefix}.jpg`, caption: 'Kept' },
        { spaces: { space: 'france' } }
      );

      expect(res.status).toBe(500);
      expect((await findFile(fileId))?.caption).toBe('Kept');
    });

    test('runs the plugin check also without values, as on the other forms', async () => {
      const res = await updateMultipart(fileId, { name: `${prefix}.jpg`, caption: 'No values' });

      expect(res.status).toBe(200);
      expect((await pluginCalls()).validated).toEqual([
        expect.objectContaining({ values: null, entityId: fileId }),
      ]);
    });

    test('runs the plugin steps on the POST /upload?id= update too', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        qs: { id: fileId },
        formData: {
          fileInfo: JSON.stringify({ name: `${prefix}.jpg`, caption: 'Legacy' }),
          plugins: JSON.stringify({ spaces: { space: 'france' } }),
        },
      });

      expect(res.status).toBe(200);
      expect((await pluginCalls()).afterSave).toEqual([
        { values: { space: 'france' }, entityId: fileId },
      ]);
    });

    test('runs no plugin step for a file that does not exist', async () => {
      const res = await updateMultipart(
        999999,
        { name: `${prefix}.jpg` },
        { spaces: { space: 'fr' } }
      );

      expect(res.status).toBe(404);
      expect(await pluginCalls()).toEqual({ validated: [], beforeSave: [], afterSave: [] });
    });

    test('runs no plugin step for a user who cannot update files', async () => {
      const rqReader = asRq(await createAdminClient(ctx.server, reader));

      const res = await updateMultipart(
        fileId,
        { name: `${prefix}.jpg`, caption: 'Refused' },
        { spaces: { space: 'france' } },
        rqReader
      );

      expect(res.status).toBe(403);
      expect(await pluginCalls()).toEqual({ validated: [], beforeSave: [], afterSave: [] });
      expect((await findFile(fileId))?.caption).toBe('Before');
    });
  });
});
