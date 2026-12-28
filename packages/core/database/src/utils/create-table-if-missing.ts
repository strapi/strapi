import type { Knex } from 'knex';

import type { Database } from '..';

/**
 * Runs `createTable` and tolerates concurrent creation by another booting instance:
 * if `createTable` throws (for example PostgreSQL `23505` on `pg_type_typname_nsp_index`
 * when two instances race between `hasTable` and `createTable`), re-checks `hasTable`
 * and succeeds if the table now exists.
 */
export const createTableIfMissing = async (
  db: Database,
  tableName: string,
  tableBuilder: (table: Knex.CreateTableBuilder) => void
): Promise<void> => {
  try {
    await db.getSchemaConnection().createTable(tableName, tableBuilder);
  } catch (error) {
    let exists = false;
    try {
      exists = await db.getSchemaConnection().hasTable(tableName);
    } catch {
      // Preserve the original table-creation error if the existence probe also fails.
    }

    if (exists) {
      return;
    }

    throw error;
  }
};
