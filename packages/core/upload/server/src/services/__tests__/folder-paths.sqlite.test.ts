/**
 * Runs the SQL of folder moves (path rewrites), the folder depth metrics and the file usage
 * subquery on a real SQLite database, on both query engines.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '@strapi/database';
import type { Context } from 'koa';

import folderService from '../folder';
import fileService from '../file';
import weeklyMetrics from '../weekly-metrics';
import adminFolderFileController from '../../controllers/admin-folder-file';
import { emitMediaMoves } from '../../audit-logs';
import { getService } from '../../utils';
import { FILE_MODEL_UID, FOLDER_MODEL_UID } from '../../constants';

jest.mock('../../utils');
jest.mock('../../controllers/validation/admin/folder-file', () => ({
  validateMoveManyFoldersFiles: jest.fn(),
  validateDeleteManyFoldersFiles: jest.fn(),
}));
jest.mock('../../audit-logs', () => ({
  ...jest.requireActual('../../audit-logs'),
  emitMediaMoves: jest.fn(async () => {}),
}));

const TABLES = [
  'upload_folders_parent_lnk',
  'files_folder_lnk',
  'files_related_mph',
  'files',
  'upload_folders',
  'strapi_database_schema',
];

const models = [
  {
    uid: FOLDER_MODEL_UID,
    tableName: 'upload_folders',
    singularName: 'folder',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
      pathId: { type: 'integer' },
      path: { type: 'string' },
      parent: {
        type: 'relation',
        relation: 'manyToOne',
        target: FOLDER_MODEL_UID,
        inversedBy: 'children',
      },
      children: {
        type: 'relation',
        relation: 'oneToMany',
        target: FOLDER_MODEL_UID,
        mappedBy: 'parent',
      },
      files: {
        type: 'relation',
        relation: 'oneToMany',
        target: FILE_MODEL_UID,
        mappedBy: 'folder',
      },
      updatedBy: { type: 'integer' },
    },
  },
  {
    uid: FILE_MODEL_UID,
    tableName: 'files',
    singularName: 'file',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
      folderPath: { type: 'string' },
      folder: {
        type: 'relation',
        relation: 'manyToOne',
        target: FOLDER_MODEL_UID,
        inversedBy: 'files',
      },
      related: { type: 'relation', relation: 'morphToMany' },
    },
  },
];

/** The same calls on either engine; returns what they read */
const scenario = async (db: Database) => {
  const seen: Record<string, unknown> = {};
  const trackUsage = jest.fn();
  jest.mocked(getService).mockReturnValue({ trackUsage } as any);

  const folder = (name: string, pathId: number, folderPath: string, parent?: number) =>
    db.query(FOLDER_MODEL_UID).create({ data: { name, pathId, path: folderPath, parent } });
  const a = await folder('a', 1, '/1');
  const b = await folder('b', 2, '/1/2', a.id);
  await folder('c', 3, '/1/2/3', b.id);
  const d = await folder('d', 4, '/4');
  const e = await folder('e', 5, '/5');
  // `/12` starts like `/1` without being below it
  await folder('l', 12, '/12');

  const file = (name: string, folderPath: string, folderId: number | null) =>
    db.query(FILE_MODEL_UID).create({ data: { name, folderPath, folder: folderId } });
  const f1 = await file('f1', '/1/2', b.id);
  await file('f2', '/1', a.id);
  const f3 = await file('f3', '/4', d.id);
  await file('f4', '/12', null);

  const readFolders = () =>
    db.query(FOLDER_MODEL_UID).findMany({
      select: ['name', 'path'],
      populate: { parent: { select: ['name'] } },
      orderBy: 'id',
    });
  const readFiles = () =>
    db.query(FILE_MODEL_UID).findMany({
      select: ['name', 'folderPath'],
      populate: { folder: { select: ['name'] } },
      orderBy: 'id',
    });

  // a folder moved by the folder service: REPLACE of its path
  await folderService.update(a.id, { name: 'a2', parent: d.id }, { user: { id: 1 } });
  seen.afterUpdate = { folders: await readFolders(), files: await readFiles() };

  // a destination that does not exist: nothing changes
  await expect(
    folderService.update(a.id, { name: 'a3', parent: 999 }, { user: { id: 1 } })
  ).rejects.toThrow('parent folder does not exist');
  seen.afterFailedUpdate = { folders: await readFolders(), files: await readFiles() };

  // folders and files moved by the controller: CONCAT of the new path and the rest of the path
  const ctx = {
    request: { body: { folderIds: [b.id], fileIds: [f3.id], destinationFolderId: e.id } },
    state: { userAbility: {} },
  } as unknown as Context;
  await adminFolderFileController.moveMany(ctx);
  seen.afterMoveMany = { folders: await readFolders(), files: await readFiles() };
  seen.moveTracking = trackUsage.mock.calls;
  seen.moves = jest.mocked(emitMediaMoves).mock.calls.map(([, moves]) => moves);

  seen.metrics = await weeklyMetrics({ strapi: strapi as any }).computeMetrics();

  // the usage subquery as a filter value
  const mph = db.table('files_related_mph') as any;
  await db
    .drizzle()
    .insert(mph)
    .values([
      { file_id: f1.id, related_id: 1, related_type: 'api::a.a', field: 'f' },
      { file_id: null, related_id: 2, related_type: 'api::a.a', field: 'f' },
    ]);
  const usage = async (operator: '$in' | '$notIn') =>
    (
      await db.query(FILE_MODEL_UID).findMany({
        select: ['name'],
        where: { id: { [operator]: fileService.getUsedFileIdsSubquery() } },
        orderBy: 'id',
      })
    ).map((row: any) => row.name);
  seen.used = await usage('$in');
  seen.unused = await usage('$notIn');

  return seen;
};

describe('folder paths on SQLite', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-upload-folder-paths-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('moves folders and files the same way on both engines', async () => {
    const run = async (engine: 'knex' | 'drizzle') => {
      jest.mocked(emitMediaMoves).mockClear();
      const db = new Database({
        connection: {
          client: 'sqlite',
          connection: { filename: path.join(dir, `${engine}.db`) },
          useNullAsDefault: true,
        },
        settings: { engine, forceMigration: true, migrations: { dir: path.join(dir, 'm') } },
      } as any);
      await db.init({ models: models as any });
      global.strapi = {
        db,
        getModel: (uid: string) => ({ collectionName: db.metadata.get(uid).tableName }),
        eventHub: { emit: jest.fn() },
        admin: {
          services: {
            permission: {
              createPermissionsManager: () => ({ sanitizeOutput: async (value: unknown) => value }),
            },
          },
        },
        log: { error: jest.fn() },
      } as any;
      try {
        for (const table of TABLES) {
          await db.connection.schema.dropTableIfExists(table);
        }
        await db.schema.sync();
        return await scenario(db);
      } finally {
        await db.destroy();
      }
    };

    const expected = await run('knex');
    const actual = await run('drizzle');

    expect(actual).toEqual(expected);

    expect(expected.afterUpdate).toMatchObject({
      folders: [
        { name: 'a2', path: '/4/1', parent: { name: 'd' } },
        { name: 'b', path: '/4/1/2', parent: { name: 'a2' } },
        { name: 'c', path: '/4/1/2/3', parent: { name: 'b' } },
        { name: 'd', path: '/4', parent: null },
        { name: 'e', path: '/5', parent: null },
        { name: 'l', path: '/12', parent: null },
      ],
      files: [
        { name: 'f1', folderPath: '/4/1/2', folder: { name: 'b' } },
        { name: 'f2', folderPath: '/4/1', folder: { name: 'a2' } },
        { name: 'f3', folderPath: '/4', folder: { name: 'd' } },
        { name: 'f4', folderPath: '/12', folder: null },
      ],
    });
    expect(expected.afterFailedUpdate).toEqual(expected.afterUpdate);

    expect(expected.afterMoveMany).toMatchObject({
      folders: [
        { name: 'a2', path: '/4/1', parent: { name: 'd' } },
        { name: 'b', path: '/5/2', parent: { name: 'e' } },
        { name: 'c', path: '/5/2/3', parent: { name: 'b' } },
        { name: 'd', path: '/4', parent: null },
        { name: 'e', path: '/5', parent: null },
        { name: 'l', path: '/12', parent: null },
      ],
      files: [
        { name: 'f1', folderPath: '/5/2', folder: { name: 'b' } },
        { name: 'f2', folderPath: '/4/1', folder: { name: 'a2' } },
        { name: 'f3', folderPath: '/5', folder: { name: 'e' } },
        { name: 'f4', folderPath: '/12', folder: null },
      ],
    });
    expect(expected.moveTracking).toEqual([
      [
        'didBulkMoveMediaLibraryElements',
        {
          eventProperties: {
            rootFolderNumber: 1,
            rootAssetNumber: 1,
            totalFolderNumber: 2,
            totalAssetNumber: 2,
          },
        },
      ],
    ]);
    expect(expected.moves).toEqual([
      [
        { kind: 'file', id: 3, name: 'f3', from: { id: 4, name: 'd' }, to: { id: 5, name: 'e' } },
        { kind: 'folder', id: 2, name: 'b', from: { id: 1, name: 'a2' }, to: { id: 5, name: 'e' } },
      ],
    ]);
    // depths 1 (d, e, l), 2 (a2, b), 3 (c)
    expect(expected.metrics).toEqual({
      assetNumber: 4,
      folderNumber: 6,
      averageDepth: 10 / 6,
      maxDepth: 3,
      averageDeviationDepth: expect.closeTo((3 * (2 / 3) + 2 * (1 / 3) + 4 / 3) / 6, 10),
    });
    expect(expected.used).toEqual(['f1']);
    expect(expected.unused).toEqual(['f2', 'f3', 'f4']);
  });
});
