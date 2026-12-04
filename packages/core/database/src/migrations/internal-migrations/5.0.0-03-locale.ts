import type { Database } from '../..';
import type { Transaction } from '../../connection';
import * as ddl from '../../schema/ddl';
import type { Migration } from '../common';

/**
 * In v4, content types with disabled i18n did not have any locale column.
 * In v5, we need to add a `locale` column to all content types.
 * Other downstream migrations will make use of this column.
 *
 * This function creates the `locale` column if it doesn't exist.
 */
const createLocaleColumn = async (trx: Transaction, db: Database, tableName: string) => {
  await trx.execute(ddl.addColumn(db, tableName, { name: 'locale', type: 'string' }));
};

export const createdLocale: Migration = {
  name: '5.0.0-03-created-locale',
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

      // Create locale column if it doesn't exist
      const hasLocaleColumn = await ddl.hasColumn(db, meta.tableName, 'locale', trx);

      if (meta.attributes.locale && !hasLocaleColumn) {
        await createLocaleColumn(trx, db, meta.tableName);
      }
    }
  },
  async down() {
    throw new Error('not implemented');
  },
};
