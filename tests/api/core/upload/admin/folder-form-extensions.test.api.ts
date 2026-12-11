import fs from 'fs';
import path from 'path';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';
import { errors, z as zod } from '@strapi/utils';
import type { Core, Data } from '@strapi/types';

const FOLDER_UID = 'plugin::upload.folder';
const FILE_UID = 'plugin::upload.file';

describe('Upload folder form extensions and copies (api)', () => {
  let strapi: Core.Strapi;
  let rq: Awaited<ReturnType<typeof createAuthRequest>>;
  let folderId: Data.ID;
  let originalId: Data.ID;

  const prefix = 'folder_form_ext';
  const imagePath = path.join(__dirname, '../utils/rec.jpg');

  const createFolder = (body: unknown) => rq({ method: 'POST', url: '/upload/folders', body });
  const updateFolder = (id: Data.ID | string, body: unknown) =>
    rq({ method: 'PUT', url: `/upload/folders/${id}`, body });
  const uploadFile = (fileInfo: unknown) =>
    rq({
      method: 'POST',
      url: '/upload/files',
      formData: { files: fs.createReadStream(imagePath), fileInfo: JSON.stringify(fileInfo) },
    });
  const findFolders = (name: string) =>
    strapi.db.query(FOLDER_UID).findMany({ where: { name: { $startsWith: name } } });

  const fieldErrors = (res: { body: any }) =>
    res.body.error?.details?.errors?.map((e: { path: string[]; message: string }) => [
      e.path,
      e.message,
    ]);

  beforeAll(async () => {
    strapi = await createStrapiInstance();
    rq = await createAuthRequest({ strapi });

    folderId = (await createFolder({ name: `${prefix}_target`, parent: null })).body.data.id;
    originalId = (await uploadFile({ name: `${prefix}_original.jpg` })).body.id;
  });

  afterAll(async () => {
    await strapi.db.query(FOLDER_UID).deleteMany({ where: { name: { $startsWith: prefix } } });
    await strapi.db.query(FILE_UID).deleteMany({ where: { name: { $startsWith: prefix } } });
    await strapi.destroy();
  });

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

      await strapi.db.query(FOLDER_UID).deleteMany({ where: { name: `${prefix}_matrix` } });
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
    const copyOfRequests = jest.fn();

    beforeAll(() => {
      strapi.db.lifecycles.subscribe({
        models: [FILE_UID],
        beforeCreate() {
          // Core checks copyOf on this route only
          const request = strapi.requestContext.get()?.request;
          if (request?.method !== 'POST' || request.path !== '/upload/files') {
            return;
          }

          const raw = request.body?.fileInfo;
          const fileInfo = typeof raw === 'string' ? JSON.parse(raw) : raw;
          copyOfRequests(fileInfo?.copyOf);
        },
      });
    });

    beforeEach(() => {
      copyOfRequests.mockReset();
    });

    test.each([
      ['no copyOf', {}],
      ['copyOf null', { copyOf: null }],
      ['the copied file id', { copyOf: 'original' }],
      ['the copied file id as a string', { copyOf: 'original-string' }],
    ])('saves the copy as without it, with %s', async (_case, extra) => {
      const copyOf = { original: originalId, 'original-string': String(originalId) }[
        String(extra.copyOf)
      ];
      const fileInfo = {
        name: `${prefix}_copy.jpg`,
        caption: 'A caption',
        ...('copyOf' in extra ? { copyOf: copyOf ?? null } : {}),
      };

      const res = await uploadFile(fileInfo);

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: `${prefix}_copy.jpg`, caption: 'A caption' });
      expect(res.body).not.toHaveProperty('copyOf');
      expect(copyOfRequests).toHaveBeenCalledWith(fileInfo.copyOf);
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
      const before = await strapi.db.query(FILE_UID).count();

      const res = await uploadFile({ name: `${prefix}_bad_copy.jpg`, copyOf });

      expect([res.status, res.body.error?.message]).toEqual([400, message]);
      expect(fieldErrors(res)).toEqual([[['fileInfo', 'copyOf'], message]]);
      expect(await strapi.db.query(FILE_UID).count()).toBe(before);
      expect(copyOfRequests).not.toHaveBeenCalled();
    });

    describe('with read limited to own files', () => {
      let utils: ReturnType<typeof createUtils>;
      let role: { id: Data.ID };
      let user: { id: Data.ID };
      let rqOwner: Awaited<ReturnType<typeof createAuthRequest>>;
      const password = 'FolderFormOwner1!';

      const uploadAsOwner = (fileInfo: unknown) =>
        rqOwner({
          method: 'POST',
          url: '/upload/files',
          formData: { files: fs.createReadStream(imagePath), fileInfo: JSON.stringify(fileInfo) },
        });

      beforeAll(async () => {
        utils = createUtils(strapi);
        role = await utils.createRole({ name: `${prefix}_owner`, description: 'Own files only' });
        await utils.assignPermissionsToRole(role.id, [
          {
            action: 'plugin::upload.read',
            subject: null,
            conditions: ['admin::is-creator'],
            properties: {},
          },
          { action: 'plugin::upload.assets.create', subject: null, conditions: [], properties: {} },
        ]);
        user = await utils.createUser({
          firstname: 'folder-form',
          lastname: 'owner',
          email: `${prefix}_owner@strapi.io`,
          password,
          isActive: true,
          roles: [role.id],
        });
        rqOwner = await createAuthRequest({
          strapi,
          userInfo: { email: `${prefix}_owner@strapi.io`, password },
        });
      });

      afterAll(async () => {
        await utils.deleteUsersById([user.id]);
        await utils.deleteRolesById([role.id]);
      });

      test('refuses a copy of a file the user cannot read, saves nothing (develop: saved it)', async () => {
        const before = await strapi.db.query(FILE_UID).count();

        const res = await uploadAsOwner({ name: `${prefix}_foreign_copy.jpg`, copyOf: originalId });

        expect([res.status, res.body.error?.message]).toEqual([403, 'Forbidden']);
        expect(await strapi.db.query(FILE_UID).count()).toBe(before);
        expect(copyOfRequests).not.toHaveBeenCalled();
      });

      test('saves a copy of a file the user created', async () => {
        const own = await uploadAsOwner({ name: `${prefix}_own.jpg` });
        copyOfRequests.mockReset();

        const res = await uploadAsOwner({ name: `${prefix}_own_copy.jpg`, copyOf: own.body.id });

        expect(res.status).toBe(201);
        expect(copyOfRequests).toHaveBeenCalledWith(own.body.id);
      });
    });
  });

  describe('with a plugin', () => {
    const afterSave = jest.fn();
    const validated = jest.fn();
    const steps = jest.fn();
    const spacesSchema = zod.object({ space: zod.string().min(1) });

    beforeAll(() => {
      strapi.service('admin::form-extensions').unstable_addInputParams('upload-folder', {
        spaces: {
          schema: spacesSchema,
          validate: ({ values, entityId, user, ability }) => {
            validated({
              values,
              entityId,
              userId: user.id,
              canRead: ability.can('plugin::upload.read'),
            });

            if (values?.space === 'forbidden') {
              throw new errors.ValidationError('This space is not allowed');
            }
          },
          // The plugin checks the parent folder, which only beforeSave gets
          beforeSave: ({ values, data }) => {
            steps('beforeSave');

            if (values?.space === 'not-in-parent' && data.parent != null) {
              throw new errors.ValidationError('Subfolders follow their top-level folder', {
                errors: [{ path: ['space'], message: 'Inherited from the parent folder' }],
              });
            }

            return values?.space === 'bad-name' ? { ...data, name: 'a/b' } : data;
          },
          afterSave,
        },
      });

      // How a plugin saves its own value in the folder's insert: `beforeSave` only changes core values
      strapi.db.lifecycles.subscribe({
        models: [FOLDER_UID],
        beforeCreate(event) {
          const request = strapi.requestContext.get()?.request;
          if (request?.method !== 'POST' || request.path !== '/upload/folders') {
            return;
          }

          steps('beforeCreate');
          if (request.body?.plugins?.spaces?.space === 'stamped') {
            event.params.data.name = `${event.params.data.name}_stamped`;
          }
        },
      });
    });

    beforeEach(async () => {
      // Runs the plugin steps too, so before the mocks are reset
      await updateFolder(folderId, { name: `${prefix}_target` });
      afterSave.mockReset();
      validated.mockReset();
      steps.mockReset();
    });

    test('runs beforeSave before the insert, where a beforeCreate lifecycle can add a value', async () => {
      const res = await createFolder({
        name: `${prefix}_stamp`,
        parent: null,
        plugins: { spaces: { space: 'stamped' } },
      });

      expect(res.status).toBe(201);
      expect(steps.mock.calls).toEqual([['beforeSave'], ['beforeCreate']]);
      expect(res.body.data.name).toBe(`${prefix}_stamp_stamped`);
      expect(afterSave).toHaveBeenCalledTimes(1);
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
      await strapi.db.query(FOLDER_UID).deleteMany({ where: { name: `${prefix}_new` } });
      await strapi.db
        .query(FOLDER_UID)
        .deleteMany({ where: { name: { $startsWith: `${prefix}_sub` } } });
    });

    test.each(routes)(
      '$route saves the folder and gives the plugin its checked value and id',
      async ({ route, send, savedName, okStatus }) => {
        const res = await send({ spaces: { space: 'france' } });

        expect(res.status).toBe(okStatus);
        expect(res.body.data).toMatchObject({ name: savedName });
        expect(res.body.data).not.toHaveProperty('plugins');
        expect(validated).toHaveBeenCalledWith({
          values: { space: 'france' },
          entityId: route === 'create' ? undefined : folderId,
          userId: expect.any(Number),
          canRead: true,
        });
        expect(afterSave).toHaveBeenCalledWith(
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
        expect(afterSave).not.toHaveBeenCalled();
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
      afterSave.mockRejectedValueOnce(new Error('Plugin save failed'));

      const res = await createFolder({
        name: `${prefix}_new`,
        parent: null,
        plugins: { spaces: { space: 'france' } },
      });

      expect(res.status).toBe(500);
      expect(await findFolders(`${prefix}_new`)).toEqual([]);
    });

    test('a failure after the update answers 500 and keeps the renamed folder', async () => {
      afterSave.mockRejectedValueOnce(new Error('Plugin save failed'));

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
      expect(validated).toHaveBeenCalledWith(expect.objectContaining({ values: undefined }));
    });
  });
});
