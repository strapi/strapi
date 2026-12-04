import type { Database } from '../..';
import type { Transaction } from '../../connection';
import * as ddl from '../../schema/ddl';
import { sql } from '../../utils/sql';
import type { Migration } from '../common';

/**
 * In v4, content types with disabled D&P did not have any `published_at` column.
 * In v5, we need to add a `published_at` column to all content types.
 * Other downstream migrations will make use of this column.
 *
 * This function creates the `published_at` column if it doesn't exist.
 */
const createPublishedAtColumn = async (trx: Transaction, db: Database, tableName: string) => {
  await trx.execute(ddl.addColumn(db, tableName, { name: 'published_at', type: 'string' }));

  // Non DP content types should have their `published_at` column set to a date
  await trx.execute(
    sql`update ${db.table(tableName)} set ${sql.identifier('published_at')} = ${new Date()}`
  );
};

export const createdPublishedAt: Migration = {
  name: '5.0.0-04-created-published-at',
  async up(trx, db) {
    for (const meta of db.metadata.values()) {
      const hasTable = await ddl.hasTable(db, meta.tableName, trx);

      if (!hasTable) {
        continue;
      }

      // Ignore non-content types
      const uid = meta.uid;
      const model = strapi.getModel(uid);
      if (!model) {
        continue;
      }

      // Create publishedAt column if it doesn't exist
      const hasPublishedAtColumn = await ddl.hasColumn(db, meta.tableName, 'published_at', trx);

      if (meta.attributes.publishedAt && !hasPublishedAtColumn) {
        await createPublishedAtColumn(trx, db, meta.tableName);
      }
    }
  },
  async down() {
    throw new Error('not implemented');
  },
};
