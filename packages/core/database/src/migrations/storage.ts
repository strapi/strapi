import { sql } from 'drizzle-orm';

import type { Database } from '..';
import * as ddl from '../schema/ddl';

export interface Options {
  db: Database;
  tableName: string;
}

export const createStorage = (opts: Options) => {
  const { db, tableName } = opts;

  const table = () => db.table(tableName);

  const hasMigrationTable = () => ddl.hasTable(db, tableName);

  const createMigrationTable = async () => {
    await ddl.runAll(
      db.getExecutor(),
      ddl.createTable(db, {
        name: tableName,
        columns: [
          { name: 'id', type: 'increments' },
          { name: 'name', type: 'string' },
          { name: 'time', type: 'datetime', args: [{ useTz: false }] },
        ],
        indexes: [],
        foreignKeys: [],
      })
    );
  };

  return {
    async logMigration({ name }: { name: string }) {
      await db.execute(
        sql`insert into ${table()} (${sql.identifier('name')}, ${sql.identifier(
          'time'
        )}) values (${name}, ${new Date()})`
      );
    },

    async unlogMigration({ name }: { name: string }) {
      await db.execute(sql`delete from ${table()} where ${sql.identifier('name')} = ${name}`);
    },

    async executed() {
      if (!(await hasMigrationTable())) {
        await createMigrationTable();
        return [];
      }

      const { rows: logs } = await db.execute<{ name: string }>(
        sql`select * from ${table()} order by ${sql.identifier('time')} asc`
      );

      return logs.map((log: { name: string }) => log.name);
    },
  };
};
