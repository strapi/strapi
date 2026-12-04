import type { Context } from 'koa';
import { sql } from '@strapi/database';
import { errors } from '@strapi/utils';

import adminFolderFileController from '../admin-folder-file';
import { getService } from '../../utils';
import { emitMediaMoves, readMediaMoves } from '../../audit-logs';

jest.mock('../../utils');
jest.mock('../validation/admin/folder-file', () => ({
  validateMoveManyFoldersFiles: jest.fn(),
  validateDeleteManyFoldersFiles: jest.fn(),
}));
jest.mock('../../audit-logs', () => ({
  readMediaMoves: jest.fn(),
  emitMediaMoves: jest.fn(),
}));

const mockGetService = getService as jest.MockedFunction<typeof getService>;

/** A query builder whose methods chain and whose result is `result`. */
const chain = (result: unknown, overrides: Record<string, () => unknown> = {}) => {
  const builder: any = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop === 'string' && prop in overrides) {
          return overrides[prop];
        }
        if (prop === 'then') {
          return (resolve: (value: unknown) => unknown) => resolve(result);
        }
        if (prop === 'execute') {
          return async () => result;
        }
        return () => builder;
      },
    }
  );

  return builder;
};

const joinTable = (name: string) => ({
  name,
  joinColumn: { name: 'join_id' },
  inverseJoinColumn: { name: 'inv_id' },
});

describe('Admin Folder File Controller - moveMany', () => {
  const moves = [{ kind: 'file', id: 1, name: 'a.png', from: null, to: null }];
  let trx: { get: jest.Mock; commit: jest.Mock; rollback: jest.Mock };
  let execute: jest.Mock;
  let ctx: any;

  beforeEach(() => {
    jest.clearAllMocks();

    mockGetService.mockReturnValue({ trackUsage: jest.fn() } as any);
    jest.mocked(readMediaMoves).mockResolvedValue(moves as any);
    jest.mocked(emitMediaMoves).mockResolvedValue(undefined);

    execute = jest.fn(async () => ({ rows: [{ id: 7 }], affectedRows: 0 }));
    const transaction = { execute };
    trx = { get: jest.fn(() => transaction), commit: jest.fn(), rollback: jest.fn() };

    global.strapi = {
      admin: {
        services: {
          permission: {
            createPermissionsManager: () => ({ sanitizeOutput: (x: unknown) => x }),
          },
        },
      },
      db: {
        transaction: jest.fn(async () => trx),
        queryBuilder: jest.fn((uid: string) =>
          chain(uid === 'plugin::upload.file' ? [{ id: 1, name: 'a.png' }] : [])
        ),
        table: jest.fn((name: string) => sql`${sql.identifier(name)}`),
        query: () => ({ findMany: async () => [] }),
        metadata: {
          get: (uid: string) => ({
            attributes: {
              folder: { joinTable: joinTable(`${uid}-folder`) },
              parent: { joinTable: joinTable(`${uid}-parent`) },
              folderPath: { columnName: 'folder_path' },
              path: { columnName: 'path' },
            },
          }),
        },
        dialect: { client: 'sqlite' },
      },
      getModel: (uid: string) => ({ collectionName: `${uid}-table` }),
      log: { error: jest.fn() },
    } as any;

    ctx = {
      request: { body: { fileIds: [1], folderIds: [], destinationFolderId: null } },
      state: { userAbility: {} },
    };
  });

  test('reads the moves inside the transaction and emits them after the commit', async () => {
    jest.mocked(emitMediaMoves).mockImplementation(async () => {
      expect(trx.commit).toHaveBeenCalled();
    });

    await adminFolderFileController.moveMany(ctx as Context);

    expect(readMediaMoves).toHaveBeenCalledWith(expect.any(Function), {
      files: [{ id: 1, name: 'a.png' }],
      folders: [],
      destinationFolderId: null,
      fileFolderJoinTable: joinTable('plugin::upload.file-folder'),
      folderParentJoinTable: joinTable('plugin::upload.folder-parent'),
      folderTable: 'plugin::upload.folder-table',
    });
    expect(emitMediaMoves).toHaveBeenCalledWith({ strapi: global.strapi }, moves);

    // The reader runs its queries in the move transaction.
    const read = jest.mocked(readMediaMoves).mock.calls[0][0];
    const rows = await read('some_table').select('id', 'name').whereIn('id', [7, 8]);
    expect(rows).toEqual([{ id: 7 }]);
    expect(global.strapi.db.table).toHaveBeenLastCalledWith('some_table');
    expect(execute).toHaveBeenCalledTimes(1);

    // Nothing to read: no query.
    await expect(read('some_table').select('id').whereIn('id', [])).resolves.toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test('responds without waiting for the audit rows', async () => {
    jest.mocked(emitMediaMoves).mockReturnValue(new Promise(() => {}));

    await adminFolderFileController.moveMany(ctx as Context);

    expect(ctx.body).toEqual({ data: { files: [], folders: [] } });
  });

  test('logs an error when the audit rows cannot be written', async () => {
    jest.mocked(emitMediaMoves).mockRejectedValue(new Error('insert failed'));

    await adminFolderFileController.moveMany(ctx as Context);
    await new Promise(process.nextTick);

    expect(global.strapi.log.error).toHaveBeenCalledWith(
      'Could not record media moves in audit logs: insert failed'
    );
  });

  test('emits nothing when the move is rolled back', async () => {
    global.strapi.db.queryBuilder = jest.fn((uid: string) =>
      chain(uid === 'plugin::upload.file' ? [{ id: 1, name: 'a.png' }] : [], {
        update() {
          throw new Error('write failed');
        },
      })
    );

    await expect(adminFolderFileController.moveMany(ctx as Context)).rejects.toThrow(
      'write failed'
    );

    expect(trx.rollback).toHaveBeenCalled();
    expect(emitMediaMoves).not.toHaveBeenCalled();
  });

  test('rejects with a ValidationError when the destination folder no longer exists', async () => {
    // The destination is deleted after the request validation: the folders lookup answers
    // `[]` and the destination lookup (`first()`) answers nothing.
    const folderResults: unknown[] = [[], undefined];
    global.strapi.db.queryBuilder = jest.fn((uid: string) =>
      chain(uid === 'plugin::upload.file' ? [{ id: 1, name: 'a.png' }] : folderResults.shift())
    );
    ctx.request.body.destinationFolderId = 2;

    await expect(adminFolderFileController.moveMany(ctx as Context)).rejects.toThrow(
      new errors.ValidationError('destination folder does not exist')
    );

    expect(trx.rollback).toHaveBeenCalled();
    expect(trx.commit).not.toHaveBeenCalled();
    expect(emitMediaMoves).not.toHaveBeenCalled();
  });
});
