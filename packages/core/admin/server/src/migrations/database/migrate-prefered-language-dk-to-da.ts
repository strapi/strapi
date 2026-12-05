import { drizzleOrm, type Database, type Migration } from '@strapi/database';

const { eq, sql } = drizzleOrm;

const ADMIN_USERS_TABLE = 'admin_users';
const PREFERED_LANGUAGE_COLUMN = 'prefered_language';

/**
 * Whether a column exists, read in the current transaction (the migration's).
 * Looks in the same schema as `db.hasTable`.
 */
const hasColumn = async (db: Database, tableName: string, columnName: string) => {
  let query;
  switch (db.dialect.client) {
    case 'sqlite':
      query = sql`select 1 as found from pragma_table_info(${tableName}) where name = ${columnName}`;
      break;
    case 'postgres':
      query = sql`select 1 as found from information_schema.columns where table_schema = ${
        db.getSchemaName() ?? sql`current_schema()`
      } and table_name = ${tableName} and column_name = ${columnName}`;
      break;
    default:
      query = sql`select 1 as found from information_schema.columns where table_schema = database() and table_name = ${tableName} and column_name = ${columnName}`;
  }

  return (await db.rows(query)).length > 0;
};

/**
 * Migrates persisted admin UI language from the legacy Danish code `dk` to ISO 639-1 `da`.
 *
 * Migrations run inside `db.transaction()`, so the queries below use its transaction.
 */
export const migrateAdminPreferedLanguageDkToDa: Migration = {
  name: 'admin::migrate-prefered-language-dk-to-da',
  async up(_trx, db) {
    const hasTable = await db.hasTable(ADMIN_USERS_TABLE);

    if (!hasTable) {
      return;
    }

    if (!(await hasColumn(db, ADMIN_USERS_TABLE, PREFERED_LANGUAGE_COLUMN))) {
      return;
    }

    const users = db.table(ADMIN_USERS_TABLE) as any;

    await db
      .drizzle()
      .update(users)
      .set({ [PREFERED_LANGUAGE_COLUMN]: 'da' })
      .where(eq(users[PREFERED_LANGUAGE_COLUMN], 'dk'));
  },
  async down() {
    throw new Error('not implemented');
  },
};
