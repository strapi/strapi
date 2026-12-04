import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { vi } from 'vitest';
import { Database, sql } from '@strapi/database';

import { insertStatement, type Row } from '../../../../utils/sql';

/**
 * A sqlite database for the unit tests of the relation utils, with the tables given as
 * `{ tableName: 'column definitions' }`. Each call creates a new database file.
 */
export const createSqliteDatabase = async (tables: Record<string, string> = {}) => {
  // the sqlite dialect resolves the filename to a path, so ':memory:' would become a file on disk
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-relations-'));

  const database = new Database({
    connection: { client: 'sqlite', connection: { filename: path.join(dir, 'test.db') } },
    settings: { migrations: { dir: path.join(dir, 'migrations') } },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  });

  for (const [tableName, columns] of Object.entries(tables)) {
    await database.execute(
      `create table ${tableName} (id integer primary key autoincrement not null, ${columns})`
    );
  }

  return {
    database,

    /** The database seen through `strapi.db`, with test doubles in place of some of its members */
    withOverrides: (overrides: Record<string, unknown>): Database =>
      Object.assign(Object.create(database), overrides) as Database,

    insertRows: (tableName: string, rows: Row[]) =>
      database.execute(insertStatement(database, tableName, rows)),

    selectRows: async (tableName: string): Promise<Row[]> =>
      (
        await database.execute(
          sql`select * from ${database.table(tableName)} order by ${sql.identifier('id')}`
        )
      ).rows,

    async destroy() {
      await database.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};

export type SqliteDatabase = Awaited<ReturnType<typeof createSqliteDatabase>>;
