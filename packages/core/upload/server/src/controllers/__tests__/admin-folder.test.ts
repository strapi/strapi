import type { Context } from 'koa';
import { errors } from '@strapi/utils';

import adminFolderController from '../admin-folder';
import { getService } from '../../utils';
import { validateCreateFolder, validateUpdateFolder } from '../validation/admin/folder';

jest.mock('../../utils');

const mockValidateUpdate = jest.fn();
jest.mock('../validation/admin/folder', () => ({
  validateCreateFolder: jest.fn(),
  validateUpdateFolder: jest.fn(() => mockValidateUpdate),
}));

describe('Admin Folder Controller - find', () => {
  const folders = [{ id: 1 }, { id: 2 }];
  const pagination = { page: 1, pageSize: 10, pageCount: 1, total: 2 };

  let findMany: jest.Mock;
  let findPage: jest.Mock;
  let transform: jest.Mock;
  let ctx: Partial<Context>;

  // `query` is what the client sent, `dbQuery` what the query transform turns
  // it into (the transform itself is covered in @strapi/utils).
  const call = (query: Record<string, unknown>, dbQuery: Record<string, unknown>) => {
    ctx = { query, state: { userAbility: {} } } as Partial<Context>;
    transform.mockReturnValue(dbQuery);

    return adminFolderController.find(ctx as Context);
  };

  beforeEach(() => {
    findMany = jest.fn().mockResolvedValue(folders);
    findPage = jest.fn().mockResolvedValue({ results: folders, pagination });
    transform = jest.fn();

    const permissionsManager = {
      validateQuery: jest.fn(),
      sanitizeQuery: jest.fn((query) => query),
      sanitizeOutput: jest.fn((data) => data),
    };

    global.strapi = {
      admin: {
        services: {
          permission: {
            createPermissionsManager: jest.fn().mockReturnValue(permissionsManager),
          },
        },
      },
      get: jest.fn().mockReturnValue({ transform }),
      db: { query: jest.fn().mockReturnValue({ findMany, findPage }) },
    } as any;
  });

  it('leaves the plugins param out of the folders query', async () => {
    const query = { sort: 'name:ASC', plugins: { spaces: { space: 'france' } } };
    // With strict types, `strapi.admin.services` entries read as `unknown`: type the mock
    const permissionService = global.strapi.admin.services.permission as {
      createPermissionsManager: () => { validateQuery: jest.Mock };
    };
    const permissionsManager = permissionService.createPermissionsManager();

    await call(query, {});

    expect(permissionsManager.validateQuery).toHaveBeenCalledWith({ sort: 'name:ASC' });
    expect(transform).toHaveBeenCalledWith(
      'plugin::upload.folder',
      expect.not.objectContaining({ plugins: expect.anything() })
    );
  });

  it('returns every folder without pagination metadata when no page is requested', async () => {
    await call({}, {});

    expect(findMany).toHaveBeenCalled();
    expect(findPage).not.toHaveBeenCalled();
    expect(ctx.body).toEqual({ data: folders });
  });

  it('returns one page with pagination metadata when page or pageSize is sent', async () => {
    await call({ pageSize: '10' }, { pageSize: 10 });

    expect(findPage).toHaveBeenCalledWith({ pageSize: 10 });
    expect(findMany).not.toHaveBeenCalled();
    expect(ctx.body).toEqual({ data: folders, pagination });
  });

  it('accepts values at the edge of the safe integer range', async () => {
    await call({ page: '2', pageSize: '1' }, { page: 2, pageSize: Number.MAX_SAFE_INTEGER });
    await call({ start: '1', limit: '1' }, { offset: Number.MAX_SAFE_INTEGER, limit: 1 });

    expect(findPage).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['pageSize', { pageSize: '1e20' }, { pageSize: 1e20 }],
    ['page offset', { page: '1e9', pageSize: '1e9' }, { page: 1e9, pageSize: 1e9 }],
    ['limit', { limit: '1e20' }, { limit: 1e20 }],
    ['start', { start: '1e20', limit: '1' }, { offset: 1e20, limit: 1 }],
  ])('rejects a %s past the safe integer range', async (_, query, dbQuery) => {
    await expect(call(query, dbQuery)).rejects.toBeInstanceOf(errors.PaginationError);

    expect(findMany).not.toHaveBeenCalled();
    expect(findPage).not.toHaveBeenCalled();
  });
});

describe('Admin Folder Controller - plugin steps', () => {
  const user = { id: 1 };
  const ability = {};
  const folderService = {
    exists: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    deleteByIds: jest.fn(),
  };
  const internalPrepare = jest.fn();
  const save = jest.fn();

  const callWith = (body: unknown, params: Record<string, unknown> = {}) => {
    const ctx = {
      params,
      request: { body },
      state: { user, userAbility: ability },
      created: jest.fn(),
      notFound: jest.fn(),
    } as unknown as Context & { created: jest.Mock; notFound: jest.Mock };

    return ctx;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getService).mockReturnValue(folderService as never);
    folderService.exists.mockResolvedValue(true);
    folderService.create.mockImplementation(async (data) => ({ id: 9, ...data }));
    folderService.update.mockImplementation(async (id, data) => ({ id, ...data }));
    save.mockImplementation((saveEntity) => saveEntity());
    internalPrepare.mockResolvedValue({ data: { name: 'from-plugin', parent: null }, save });

    global.strapi = {
      admin: {
        services: {
          'form-extensions': { internal_prepare: internalPrepare },
          permission: {
            createPermissionsManager: () => ({ sanitizeOutput: (data: unknown) => data }),
          },
        },
      },
    } as any;
  });

  it('runs the plugin steps on create, then checks and saves what they return', async () => {
    const body = { name: 'Campaigns', parent: null, plugins: { spaces: { space: 'fr' } } };
    const ctx = callWith(body);

    await adminFolderController.create(ctx);

    expect(internalPrepare).toHaveBeenCalledWith('upload-folder', { body, user, ability });
    expect(validateCreateFolder).toHaveBeenCalledWith({ name: 'from-plugin', parent: null });
    expect(folderService.create).toHaveBeenCalledWith(
      { name: 'from-plugin', parent: null },
      { user }
    );
    expect(ctx.created).toHaveBeenCalledWith({
      data: { id: 9, name: 'from-plugin', parent: null },
    });
  });

  it('deletes the new folder when a plugin fails after the create', async () => {
    await adminFolderController.create(callWith({ name: 'Campaigns', parent: null }));

    const undo = save.mock.calls[0][1];
    await undo({ id: 9 });

    expect(folderService.deleteByIds).toHaveBeenCalledWith([9]);
  });

  it('gives the plugin steps the folder id on update, and keeps the folder when they fail', async () => {
    const body = { name: 'Campaigns', plugins: { spaces: { space: 'fr' } } };
    const ctx = callWith(body, { id: '4' });

    await adminFolderController.update(ctx);

    expect(internalPrepare).toHaveBeenCalledWith('upload-folder', {
      body,
      user,
      ability,
      entityId: 4,
    });
    expect(validateUpdateFolder).toHaveBeenCalledWith('4');
    expect(folderService.update).toHaveBeenCalledWith(
      '4',
      { name: 'from-plugin', parent: null },
      { user }
    );
    expect(save.mock.calls[0]).toHaveLength(1);
  });

  it('answers 404 for a folder that does not exist, before any plugin step', async () => {
    folderService.exists.mockResolvedValue(false);
    const ctx = callWith({ name: 'Campaigns' }, { id: '404' });

    await adminFolderController.update(ctx);

    expect(folderService.exists).toHaveBeenCalledWith({ id: '404' });
    expect(ctx.notFound).toHaveBeenCalledWith('folder not found');
    expect(internalPrepare).not.toHaveBeenCalled();
    expect(folderService.update).not.toHaveBeenCalled();
  });
});
