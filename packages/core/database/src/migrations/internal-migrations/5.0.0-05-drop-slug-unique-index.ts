/**
 * In V4 slug fields contained a unique index.
 * In V5 slug fields should not have a unique index.
 *
 * This migration drops existing unique indexes from slug fields so downstream migrations
 * can work on the data without violating the unique index.
 */
import type { Database } from '../..';
import type { Transaction } from '../../connection';
import * as ddl from '../../schema/ddl';
import type { Migration } from '../common';

const dropIndex = async (trx: Transaction, db: Database, tableName: string, columnName: string) => {
  // A failed statement aborts a postgres transaction: run it in a savepoint
  const savepoint = await trx.savepoint();
  try {
    // NOTE: Can not use "identifiers" utility, as the 5.0.0-01 migration does not rename this particular index
    // to `tableName_columnName_uq`.
    await ddl.runAll(
      savepoint,
      ddl.dropIndex(db, tableName, {
        name: `${tableName}_${columnName}_unique`,
        columns: [columnName],
        type: 'unique',
      })
    );
    await savepoint.commit();
  } catch {
    // If unique index does not exist, do nothing
    await savepoint.rollback();
  }
};

export const dropSlugFieldsIndex: Migration = {
  name: '5.0.0-05-drop-slug-fields-index',
  async up(trx, db) {
    for (const meta of db.metadata.values()) {
      const hasTable = await ddl.hasTable(db, meta.tableName, trx);
      if (!hasTable) {
        continue;
      }

      for (const attribute of Object.values(meta.attributes)) {
        if (attribute.type === 'uid' && attribute.columnName) {
          await dropIndex(trx, db, meta.tableName, attribute.columnName);
        }
      }
    }
  },
  async down() {
    throw new Error('not implemented');
  },
};
