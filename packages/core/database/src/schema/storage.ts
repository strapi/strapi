import crypto from 'crypto';

import { sql } from 'drizzle-orm';

import type { Database } from '..';
import type { Schema } from './types';
import * as ddl from './ddl';

const TABLE_NAME = 'strapi_database_schema';

export default (db: Database) => {
  const table = () => db.table(TABLE_NAME);

  const hasSchemaTable = () => ddl.hasTable(db, TABLE_NAME);

  const createSchemaTable = async () => {
    await ddl.runAll(
      db.getExecutor(),
      ddl.createTable(db, {
        name: TABLE_NAME,
        columns: [
          { name: 'id', type: 'increments' },
          { name: 'schema', type: 'json' },
          { name: 'time', type: 'datetime', args: [{ useTz: false }] },
          { name: 'hash', type: 'string' },
        ],
        indexes: [],
        foreignKeys: [],
      })
    );
  };

  const checkTableExists = async () => {
    if (!(await hasSchemaTable())) {
      await createSchemaTable();
    }
  };

  return {
    async read(): Promise<{
      id: number;
      time: Date;
      hash: string;
      schema: Schema;
    } | null> {
      await checkTableExists();

      // NOTE: We get the ID first before fetching the exact entry for performance on MySQL/MariaDB
      // See: https://github.com/strapi/strapi/issues/20312
      const {
        rows: [getSchemaID],
      } = await db.execute<{ id: number }>(
        sql`select ${sql.identifier('id')} from ${table()} order by ${sql.identifier('time')} desc limit 1`
      );

      if (!getSchemaID) {
        return null;
      }

      const {
        rows: [res],
      } = await db.execute<{ id: number; time: Date; hash: string; schema: any }>(
        sql`select * from ${table()} where ${sql.identifier('id')} = ${getSchemaID.id} limit 1`
      );

      if (!res) {
        return null;
      }

      const parsedSchema = typeof res.schema === 'object' ? res.schema : JSON.parse(res.schema);

      return {
        ...res,
        schema: parsedSchema,
      };
    },

    hashSchema(schema: Schema) {
      // Sort tables by name for deterministic hashing regardless of insertion order
      const sorted = {
        ...schema,
        tables: schema.tables.toSorted((a, b) => a.name.localeCompare(b.name)),
      };
      return crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
    },

    async add(schema: Schema) {
      await checkTableExists();

      // NOTE: we can remove this to add history
      await db.execute(sql`delete from ${table()}`);

      const time = new Date();

      await db.execute(
        sql`insert into ${table()} (${sql.identifier('schema')}, ${sql.identifier(
          'hash'
        )}, ${sql.identifier('time')}) values (${JSON.stringify(schema)}, ${this.hashSchema(
          schema
        )}, ${time})`
      );
    },

    async clear() {
      await checkTableExists();

      await db.execute(sql`delete from ${table()}`);
    },
  };
};
