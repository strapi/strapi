import createDebug from 'debug';
import type { Migration } from '../common';
import type { Metadata } from '../../metadata';
import { type Database } from '../..';
import type { Transaction } from '../../connection';
import { identifiers } from '../../utils/identifiers';
import { sql } from '../../utils/sql';
import * as ddl from '../../schema/ddl';

const debug = createDebug('strapi::database::migration');

type NameDiff<T> = {
  short: T;
  full: T;
};

type IndexDiff = NameDiff<{ index: number; key: string; tableName: string; indexName: string }>;

// key isn't really used except for debugging, but it's helpful to track down problems
type IdentifierDiffs = {
  indexes: IndexDiff[];
  tables: NameDiff<{ index: number; key: string; tableName: string }>[];
  columns: NameDiff<{ index: number; key: string; tableName: string; columnName: string }>[];
};

export const renameIdentifiersLongerThanMaxLength: Migration = {
  name: '5.0.0-rename-identifiers-longer-than-max-length',
  async up(trx, db) {
    const md = db.metadata;

    const diffs = findDiffs(md);
    // migrate indexes before tables so we know to target the original tableName
    for (const indexDiff of diffs.indexes) {
      await renameIndex(trx, db, indexDiff);
    }

    // migrate columns before table names so we know to target the original tableName
    for (const columnDiff of diffs.columns) {
      const { full, short } = columnDiff;
      const tableName = full.tableName;

      const hasTable = await ddl.hasTable(db, tableName, trx);

      if (hasTable) {
        const hasColumn = await ddl.hasColumn(db, tableName, full.columnName, trx);

        if (hasColumn) {
          debug(`renaming column ${full.columnName} to ${short.columnName}`);
          await trx.execute(ddl.renameColumn(db, tableName, full.columnName, short.columnName));
        }
      }
    }

    // migrate table names
    for (const tableDiff of diffs.tables) {
      const hasTable = await ddl.hasTable(db, tableDiff.full.tableName, trx);

      if (hasTable) {
        debug(`renaming table ${tableDiff.full.tableName} to ${tableDiff.short.tableName}`);
        await trx.execute(ddl.renameTable(db, tableDiff.full.tableName, tableDiff.short.tableName));
      }
    }
  },
  async down() {
    throw new Error('not implemented');
  },
};

const renameIndex = async (trx: Transaction, db: Database, diff: IndexDiff) => {
  const client = db.dialect.client;
  const short = diff.short;
  const full = diff.full;

  if (full.indexName === short.indexName) {
    debug(`not renaming index ${full.indexName} because name hasn't changed`);
    return;
  }

  // fk indexes can't be easily renamed, and will be recreated by db sync
  // if this misses something due to the loose string matching, it's not critical, it just means index will be rebuilt in db sync
  if (short.indexName.endsWith('fk') || full.indexName.endsWith('fk')) {
    return;
  }

  let statement;
  if (client === 'mysql') {
    statement = sql`ALTER TABLE ${db.table(full.tableName)} RENAME INDEX ${sql.identifier(
      full.indexName
    )} TO ${sql.identifier(short.indexName)}`;
  } else if (client === 'postgres') {
    const schema = db.getSchemaName();
    const index = schema
      ? sql`${sql.identifier(schema)}.${sql.identifier(full.indexName)}`
      : sql.identifier(full.indexName);
    statement = sql`ALTER INDEX ${index} RENAME TO ${sql.identifier(short.indexName)}`;
  } else {
    // SQLite doesn't support renaming, so rather than trying to drop/recreate we'll let db sync handle it
    debug(`SQLite does not support index renaming, not renaming index ${full.indexName}`);
    return;
  }

  debug(`renaming index from ${full.indexName} to ${short.indexName}`);

  // If schema creation has never actually run before, none of these will exist, and they will throw an error
  // we have no way of running an "if exists" other than a per-dialect manual check, which we won't do
  // because even if it fails for some other reason, the schema sync will recreate them anyway
  // Therefore, we run it in a savepoint (the migration runs in a transaction) so that we can suppress the error
  const savepoint = await trx.savepoint();
  try {
    await savepoint.execute(statement);
    await savepoint.commit();
  } catch (err) {
    await savepoint.rollback();
    debug(`error renaming index: ${JSON.stringify(err)}`);
  }
};

const findDiffs = (shortMap: Metadata) => {
  const diffs = {
    tables: [],
    columns: [],
    indexes: [],
  } as IdentifierDiffs;

  const shortArr = Array.from(shortMap.entries());

  shortArr.forEach(([, shortObj], index) => {
    const fullTableName = identifiers.getUnshortenedName(shortObj.tableName);
    if (!fullTableName) {
      throw new Error(`Missing full table name for ${shortObj.tableName}`);
    }

    // find table name diffs
    if (shortObj.tableName !== fullTableName) {
      diffs.tables.push({
        full: {
          index,
          key: 'tableName',
          tableName: fullTableName,
        },
        short: {
          index,
          key: 'tableName',
          tableName: shortObj.tableName,
        },
      });
    }

    // find column name diffs
    for (const attrKey in shortObj.attributes) {
      if (shortObj.attributes[attrKey].type === 'relation') {
        continue;
      }

      // TODO: add more type checks so we don't need any
      const attr = shortObj.attributes[attrKey] as any;
      const shortColumnName = attr.columnName;
      const longColumnName = identifiers.getUnshortenedName(shortColumnName);

      if (!shortColumnName || !longColumnName) {
        throw new Error(`missing column name(s) for attribute ${JSON.stringify(attr, null, 2)}`);
      }
      if (shortColumnName && longColumnName && shortColumnName !== longColumnName) {
        diffs.columns.push({
          short: {
            index,
            tableName: fullTableName, // NOTE: this means that we must rename columns before tables
            key: `attributes.${attrKey}`,
            columnName: shortColumnName,
          },
          full: {
            index,
            tableName: fullTableName,
            key: `attributes.${attrKey}`,
            columnName: longColumnName,
          },
        });
      }
    }

    // find index name diffs
    // eslint-disable-next-line guard-for-in
    for (const attrKey in shortObj.indexes) {
      const shortIndexName = shortObj.indexes[attrKey].name;
      const longIndexName = identifiers.getUnshortenedName(shortIndexName);
      if (!longIndexName) {
        throw new Error(`Missing full index name for ${shortIndexName}`);
      }

      if (shortIndexName && longIndexName && shortIndexName !== longIndexName) {
        diffs.indexes.push({
          short: {
            index,
            tableName: fullTableName, // NOTE: this means that we must rename columns before tables
            key: `indexes.${attrKey}`,
            indexName: shortIndexName,
          },
          full: {
            index,
            tableName: fullTableName,
            key: `indexes.${attrKey}`,
            indexName: longIndexName,
          },
        });
      }
    }
  });

  return diffs;
};
