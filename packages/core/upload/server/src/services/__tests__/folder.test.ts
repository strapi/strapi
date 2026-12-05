import { errors } from '@strapi/utils';
import { sortBy } from 'lodash';

import folderService from '../folder';

jest.mock('lodash', () => {
  const actual = jest.requireActual('lodash');

  return { ...actual, sortBy: jest.fn(actual.sortBy) };
});

const folderUID = '1';
const rootPathRegex = /^\/[0-9]*$/i;
const folderPathRegex = new RegExp(`^/${folderUID}/[0-9]*$`, 'i');

describe('folder', () => {
  describe('setPathIdAndPath', () => {
    beforeAll(() => {
      global.strapi = {
        db: {
          queryBuilder: () => ({
            max: () => ({
              first: () => ({
                execute: () => ({ max: 2 }),
              }),
            }),
          }),
          query() {
            return {
              findOne: jest.fn(() => ({ path: `/${folderUID}` })),
            };
          },
        },
      } as any;
    });

    test.each([
      [{ parent: 1 }, folderPathRegex],
      [{}, rootPathRegex],
      [{ parent: null }, rootPathRegex],
    ])('inputs %s', async (folder, expectedPath) => {
      const clonedFolder = { ...folder };
      const result = await folderService.setPathIdAndPath(clonedFolder);

      expect(result).toBe(clonedFolder);
      expect(result).toMatchObject({
        ...folder,
        pathId: expect.any(Number),
        path: expect.stringMatching(expectedPath),
      });
    });

    test('rejects with a ValidationError when the parent folder does not exist', async () => {
      const { db } = global.strapi;
      global.strapi = {
        db: { ...db, query: () => ({ findOne: jest.fn(async () => null) }) },
      } as any;

      try {
        await expect(folderService.setPathIdAndPath({ parent: 1 })).rejects.toThrow(
          new errors.ValidationError('parent folder does not exist')
        );
      } finally {
        global.strapi = { db } as any;
      }
    });
  });

  describe('update', () => {
    const joinTableName = 'upload_folders_parent_lnk';

    type Chain = Record<string, (...args: unknown[]) => unknown> & { calls: string[] };

    let trx: { get: jest.Mock; commit: jest.Mock; rollback: jest.Mock };
    let queryBuilder: jest.Mock;
    let rows: jest.Mock;
    let drizzle: jest.Mock;

    // `movedFolder` is what the locked lookup of the moved folder answers, `destinationFolder`
    // what the lookup of the new parent answers (`undefined`: the row is gone).
    const mockDatabase = ({
      movedFolder,
      destinationFolder,
      client = 'postgres',
    }: {
      movedFolder: { pathId: number; path: string } | undefined;
      destinationFolder: { path: string } | undefined;
      client?: string;
    }) => {
      trx = { get: jest.fn(), commit: jest.fn(), rollback: jest.fn() };

      const createChain = (resolve: (calls: string[]) => unknown): Chain => {
        const chain = { calls: [] } as unknown as Chain;
        [
          'select',
          'where',
          'orWhere',
          'transacting',
          'forUpdate',
          'set',
          'first',
          'delete',
          'insert',
          'update',
          'execute',
        ].forEach((method) => {
          chain[method] = () => {
            chain.calls.push(method);
            if (method === 'execute') {
              return Promise.resolve(resolve(chain.calls));
            }
            return chain;
          };
        });
        // The Drizzle chain is awaited directly, without `execute()`.
        chain.then = (onFulfilled: unknown, onRejected: unknown) =>
          Promise.resolve(resolve(chain.calls)).then(
            onFulfilled as (value: unknown) => unknown,
            onRejected as (reason: unknown) => unknown
          );
        return chain;
      };

      queryBuilder = jest.fn((uid: string) =>
        createChain(() => (uid === joinTableName ? 0 : movedFolder))
      );

      global.strapi = {
        getModel: (uid: string) => ({ collectionName: uid }),
        db: {
          query: () => ({
            findOne: jest.fn(async () => ({ id: 2, name: 'moved', parent: null })),
            update: jest.fn(async () => ({ id: 2, name: 'moved' })),
          }),
          transaction: jest.fn(async () => trx),
          queryBuilder,
          // the lookup of the destination folder
          rows: (rows = jest.fn(async () => (destinationFolder ? [destinationFolder] : []))),
          // the path rewrites
          drizzle: (drizzle = jest.fn(() => createChain(() => 1))),
          table: (name: string) => ({ name, id: 'id', path: 'path', folder_path: 'folder_path' }),
          dialect: { client },
          metadata: {
            get: () => ({
              attributes: {
                parent: {
                  joinTable: {
                    name: joinTableName,
                    joinColumn: { name: 'folder_id' },
                    inverseJoinColumn: { name: 'inv_folder_id' },
                  },
                },
                path: { columnName: 'path' },
                folderPath: { columnName: 'folder_path' },
              },
            }),
          },
        },
        eventHub: { emit: jest.fn() },
      } as any;
    };

    test('rejects with a ValidationError when the destination folder no longer exists', async () => {
      // Deleted after the request validation checked it: the lookup answers nothing.
      mockDatabase({ movedFolder: { pathId: 2, path: '/2' }, destinationFolder: undefined });

      await expect(
        folderService.update(2, { name: 'moved', parent: 1 }, { user: { id: 1 } })
      ).rejects.toThrow(new errors.ValidationError('parent folder does not exist'));

      expect(trx.rollback).toHaveBeenCalled();
      expect(trx.commit).not.toHaveBeenCalled();
      // The parent link is left untouched: no row points at the missing folder.
      expect(queryBuilder).not.toHaveBeenCalledWith(joinTableName);
    });

    test('answers nothing when the moved folder does not exist', async () => {
      mockDatabase({ movedFolder: undefined, destinationFolder: { path: '/1' } });

      await expect(
        folderService.update(2, { name: 'moved', parent: 1 }, { user: { id: 1 } })
      ).resolves.toBeUndefined();

      expect(trx.rollback).toHaveBeenCalled();
      expect(trx.commit).not.toHaveBeenCalled();
      expect(queryBuilder).not.toHaveBeenCalledWith(joinTableName);
      expect(rows).not.toHaveBeenCalled();
      expect(drizzle).not.toHaveBeenCalled();
    });

    /** The SQL text of the destination lookup, without its parameters */
    const lookupText = () => {
      const text = (query: any): string =>
        query.queryChunks
          .map((chunk: any) => {
            if (chunk?.queryChunks) {
              return text(chunk);
            }
            // a parameter is the value itself, a piece of SQL text has a `value`
            return typeof chunk === 'object' ? [chunk.value].flat().join('') : '';
          })
          .join('');
      return text(rows.mock.calls[0][0]);
    };

    test.each([
      ['postgres', ' for share'],
      ['mysql', ' lock in share mode'],
      ['sqlite', ''],
    ])(
      'takes a share lock on the destination folder, not an exclusive one (%s)',
      async (client, lock) => {
        mockDatabase({
          movedFolder: { pathId: 2, path: '/2' },
          destinationFolder: { path: '/1' },
          client,
        });

        await folderService.update(2, { name: 'moved', parent: 1 }, { user: { id: 1 } });

        expect(trx.commit).toHaveBeenCalled();
        // A share lock keeps the destination from being deleted or moved until the move commits,
        // and still lets other requests create subfolders or upload files into it. SQLite has
        // no such clause.
        expect(rows).toHaveBeenCalledWith(expect.anything(), trx);
        expect(lookupText()).toMatch(new RegExp(` limit 1${lock}$`));
        expect(lookupText()).not.toContain('for update');
        // the path rewrites run in the move transaction too
        expect(drizzle).toHaveBeenCalledTimes(2);
        drizzle.mock.calls.forEach((call) => expect(call).toEqual([trx]));
      }
    );
  });

  describe('getStructure', () => {
    const rows = [
      { id: 1, name: 'Zeta', parent: null },
      { id: 2, name: 'alpha', parent: null },
      { id: 3, name: 'Beta', parent: null },
      { id: 4, name: 'b', parent: 1 },
      { id: 5, name: 'a', parent: 1 },
      { id: 6, name: 'c', parent: 5 },
      { id: 7, name: 'a', parent: 1 },
    ];

    beforeAll(() => {
      const queryBuilder: {
        alias: string;
        getAlias: () => string;
        select: jest.Mock;
        join: jest.Mock;
        execute: jest.Mock;
      } = {
        alias: 't0',
        getAlias: () => 't1',
        select: jest.fn(() => queryBuilder),
        join: jest.fn(() => queryBuilder),
        execute: jest.fn(async () => rows.map((row) => ({ ...row }))),
      };

      global.strapi = {
        db: {
          metadata: {
            get: () => ({
              attributes: {
                parent: {
                  joinTable: {
                    name: 'upload_folders_parent_lnk',
                    joinColumn: { name: 'folder_id', referencedColumn: 'id' },
                    inverseJoinColumn: { name: 'inv_folder_id' },
                  },
                },
              },
            }),
          },
          queryBuilder: () => queryBuilder,
        },
      } as any;
    });

    test('nests folders under their parent and sorts every level by name', async () => {
      const structure = await folderService.getStructure();

      // Case-sensitive code-point order ('Beta' < 'Zeta' < 'alpha') is what
      // `sortBy` has always returned. It documents current behaviour, not a spec.
      expect(structure).toEqual([
        { id: 3, name: 'Beta', children: [] },
        {
          id: 1,
          name: 'Zeta',
          children: [
            // Same name: ties keep the order the rows came back in (stable sort)
            { id: 5, name: 'a', children: [{ id: 6, name: 'c', children: [] }] },
            { id: 7, name: 'a', children: [] },
            { id: 4, name: 'b', children: [] },
          ],
        },
        { id: 2, name: 'alpha', children: [] },
      ]);

      // Type-level check: children are nodes, not ids (verified by test:ts:back)
      // @ts-expect-error - a node's children cannot be read as a list of ids
      const childIds: number[] = structure[1].children;
      expect(childIds).toHaveLength(3);
    });

    test('sorts each folder once, not once per insertion', async () => {
      const sortBySpy = sortBy as unknown as jest.Mock;
      sortBySpy.mockClear();

      await folderService.getStructure();

      // One sort per children list, each folder in exactly one of them: the
      // sorted list lengths add up to the number of folders. Re-sorting the
      // growing list on every insertion, as the code used to, adds up to more
      // (1 + 2 + … + N for N siblings).
      // This deliberately checks the implementation: it is the only guard
      // against the quadratic loop coming back. Update it if the sort changes.
      const sortedElements = sortBySpy.mock.calls.reduce(
        (sum: number, [list]: [unknown[]]) => sum + list.length,
        0
      );

      expect(sortedElements).toBe(rows.length);
    });
  });

  describe('getNamePaths', () => {
    const findMany = jest.fn(async () => [
      { pathId: 1, name: 'Clients' },
      { pathId: 2, name: 'Acme' },
    ]);

    beforeAll(() => {
      global.strapi = {
        db: {
          query: () => ({ findMany }),
        },
      } as any;
    });

    beforeEach(() => {
      findMany.mockClear();
    });

    test.each([
      ['/1/2', '/Clients/Acme'],
      ['/imported', '/'],
      ['/legacy/nested', '/'],
      ['/1/xx/2', '/Clients/Acme'],
    ])('maps %s to %s', async (path, namePath) => {
      expect(await folderService.getNamePaths([path])).toEqual({ [path]: namePath });
    });

    test('skips a folder without a path', async () => {
      expect(await folderService.getNamePaths([null, '/1'])).toEqual({ '/1': '/Clients' });
    });

    test.each(['99999999999', '2147483648', '1e21'])(
      'skips the out-of-range segment %s without querying it',
      async (segment) => {
        const path = `/1/${segment}/2`;

        expect(await folderService.getNamePaths([path])).toEqual({ [path]: '/Clients/Acme' });
        expect(findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { pathId: { $in: [1, 2] } } })
        );
      }
    );
  });
});
