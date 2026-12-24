/* eslint-disable @typescript-eslint/no-namespace */
import { isEmpty } from 'lodash';
import type { Knex } from 'knex';

import {
  isBidirectional,
  isOneToAny,
  isManyToAny,
  isAnyToOne,
  hasOrderColumn,
  hasInverseOrderColumn,
} from '../metadata';
import { createQueryBuilder } from '../query';
import { addSchema } from '../utils/knex';
import type { Database } from '..';
import type { ID, Relation, Model } from '../types';

declare module 'knex' {
  namespace Knex {
    interface ChainableInterface {
      transacting(trx?: Knex.Transaction): this;
    }
  }
}

//  TODO: This is a short term solution, to not steal relations from the same document.
const getDocumentSiblingIdsQuery = (tableName: string, id: ID) => {
  // Find if the model is a content type or something else (e.g. component)
  // to only get the documentId if it's a content type
  const models: Model[] = Array.from(strapi.db.metadata.values());

  const isContentType = models.find((model) => {
    return model.tableName === tableName && model.attributes.documentId;
  });

  if (!isContentType) {
    return [id];
  }

  // NOTE: SubQueries are wrapped in a function to not reuse the same connection,
  // which causes infinite self references
  return function findDocumentSiblingIds(query) {
    query
      .select('id')
      .from(tableName)
      // Get all child ids of the document id
      .whereIn('document_id', (documentIDSubQuery) => {
        documentIDSubQuery
          .from(tableName)
          // get document id related to the current id
          .select('document_id')
          .where('id', id);
      });
  } satisfies Knex.QueryCallback;
};

/**
 * If some relations currently exist for this oneToX relation, on the one side, this function removes them and update the inverse order if needed.
 */
const deletePreviousOneToAnyRelations = async ({
  id,
  attribute,
  relIdsToadd,
  db,
  transaction: trx,
}: {
  id: ID;
  attribute: Relation.Bidirectional;
  relIdsToadd: ID[];
  db: Database;
  transaction?: Knex.Transaction;
}) => {
  if (!(isBidirectional(attribute) && isOneToAny(attribute))) {
    throw new Error(
      'deletePreviousOneToAnyRelations can only be called for bidirectional oneToAny relations'
    );
  }
  const { joinTable } = attribute;
  const { joinColumn, inverseJoinColumn } = joinTable;

  const con = db.getConnection();

  await con
    .delete()
    .from(joinTable.name)
    // Exclude the ids of the current document
    .whereNotIn(joinColumn.name, getDocumentSiblingIdsQuery(joinColumn.referencedTable!, id))
    // Include all the ids that are being connected
    .whereIn(inverseJoinColumn.name, relIdsToadd)
    .where(joinTable.on || {})
    .transacting(trx);

  await cleanOrderColumns({ attribute, db, inverseRelIds: relIdsToadd, transaction: trx });
};

/**
 * If a relation currently exists for this xToOne relations, this function removes it and update the inverse order if needed.
 */
const deletePreviousAnyToOneRelations = async ({
  id,
  attribute,
  relIdToadd,
  db,
  transaction: trx,
}: {
  id: ID;
  attribute: Relation.Bidirectional;
  relIdToadd: ID;
  db: Database;
  transaction?: Knex.Transaction;
}) => {
  const { joinTable } = attribute;
  const { joinColumn, inverseJoinColumn } = joinTable;
  const con = db.getConnection();

  if (!isAnyToOne(attribute)) {
    throw new Error('deletePreviousAnyToOneRelations can only be called for anyToOne relations');
  }
  // handling manyToOne
  if (isManyToAny(attribute)) {
    // if the database integrity was not broken relsToDelete is supposed to be of length 1
    const relsToDelete = await con
      .select(inverseJoinColumn.name)
      .from(joinTable.name)
      .where(joinColumn.name, id)
      .whereNotIn(
        inverseJoinColumn.name,
        getDocumentSiblingIdsQuery(inverseJoinColumn.referencedTable!, relIdToadd)
      )
      .where(joinTable.on || {})
      .transacting(trx);

    const relIdsToDelete = relsToDelete.map((rel) => rel[inverseJoinColumn.name]);

    await createQueryBuilder(joinTable.name, db)
      .delete()
      .where({
        [joinColumn.name]: id,
        [inverseJoinColumn.name]: { $in: relIdsToDelete },
      })
      .where(joinTable.on || {})
      .transacting(trx)
      .execute();

    await cleanOrderColumns({ attribute, db, inverseRelIds: relIdsToDelete, transaction: trx });

    // handling oneToOne
  } else {
    await con
      .delete()
      .from(joinTable.name)
      .where(joinColumn.name, id)
      // Exclude the ids of the current document
      .whereNotIn(
        inverseJoinColumn.name,
        getDocumentSiblingIdsQuery(inverseJoinColumn.referencedTable!, relIdToadd)
      )
      .where(joinTable.on || {})
      .transacting(trx);
  }
};

/**
 * Delete all or some relations of entity field
 */
const deleteRelations = async ({
  id,
  attribute,
  db,
  relIdsToNotDelete = [],
  relIdsToDelete = [],
  transaction: trx,
}: {
  id: ID;
  attribute: Relation.Bidirectional;
  db: Database;
  relIdsToNotDelete?: ID[];
  relIdsToDelete?: ID[] | 'all';
  transaction?: Knex.Transaction;
}) => {
  const { joinTable } = attribute;
  const { joinColumn, inverseJoinColumn } = joinTable;
  const all = relIdsToDelete === 'all';

  // Removing every relation of the entity leaves no row on its side to renumber, and the other
  // side only has order values to fix when the relation is bidirectional. Everything else needs
  // the batched deletion below, which renumbers the order columns as it goes.
  const deletesEverything = all && isEmpty(relIdsToNotDelete);
  const needsOrderCleanup =
    hasInverseOrderColumn(attribute) || (hasOrderColumn(attribute) && !deletesEverything);

  if (needsOrderCleanup) {
    let lastId: ID = 0;
    let done = false;
    const batchSize = 100;

    while (!done) {
      const batchToDelete: Record<string, ID>[] = await createQueryBuilder(joinTable.name, db)
        .select(inverseJoinColumn.name)
        .where({
          [joinColumn.name]: id,
          id: { $gt: lastId },
          [inverseJoinColumn.name]: { $notIn: relIdsToNotDelete },
          ...(all ? {} : { [inverseJoinColumn.name]: { $in: relIdsToDelete } }),
        })
        .where(joinTable.on || {})
        .orderBy('id')
        .limit(batchSize)
        .transacting(trx)
        .execute();

      done = batchToDelete.length < batchSize;
      lastId = batchToDelete[batchToDelete.length - 1]?.id || 0;

      const batchIds = batchToDelete.map((row) => row[inverseJoinColumn.name]);

      await createQueryBuilder(joinTable.name, db)
        .delete()
        .where({
          [joinColumn.name]: id,
          [inverseJoinColumn.name]: { $in: batchIds },
        })
        .where(joinTable.on || {})
        .transacting(trx)
        .execute();

      await cleanOrderColumns({ attribute, db, id, inverseRelIds: batchIds, transaction: trx });
    }
  } else {
    await createQueryBuilder(joinTable.name, db)
      .delete()
      .where({
        [joinColumn.name]: id,
        [inverseJoinColumn.name]: { $notIn: relIdsToNotDelete },
        ...(all ? {} : { [inverseJoinColumn.name]: { $in: relIdsToDelete } }),
      })
      .where(joinTable.on || {})
      .transacting(trx)
      .execute();
  }
};

/**
 * Maximum number of rows renumbered by a single MySQL `UPDATE ... CASE` statement.
 * Each row adds three bindings (CASE WHEN/THEN + IN list), so this keeps statements
 * well below `max_allowed_packet` even for large join tables.
 */
const ORDER_UPDATE_CHUNK_SIZE = 500;

type OrderValue = number | string | null | undefined;

/**
 * Compare two order values the way MySQL does for `ORDER BY col ASC`: NULLs first.
 */
const compareOrderValues = (a: OrderValue, b: OrderValue) => {
  const aIsNull = a === null || a === undefined;
  const bIsNull = b === null || b === undefined;

  if (aIsNull || bIsNull) {
    if (aIsNull && bIsNull) return 0;
    return aIsNull ? -1 : 1;
  }

  return Number(a) - Number(b);
};

const compareIds = (a: ID, b: ID) => {
  const aNum = Number(a);
  const bNum = Number(b);

  if (!Number.isNaN(aNum) && !Number.isNaN(bNum)) {
    return aNum - bNum;
  }

  return String(a).localeCompare(String(b));
};

/**
 * MySQL / MariaDB only.
 * Renumber order columns with single-table, PK-keyed `UPDATE ... CASE` statements, applied
 * in bounded chunks. A multi-table UPDATE joined to a derived ROW_NUMBER() table is rejected
 * by MariaDB Galera Cluster (errno 4165, "Galera replication not supported").
 */
const applyMysqlOrderUpdates = async ({
  db,
  tableName,
  columnName,
  ranked,
  transaction: trx,
}: {
  db: Database;
  tableName: string;
  columnName: string;
  ranked: { id: ID; order: number }[];
  transaction?: Knex.Transaction;
}) => {
  for (let i = 0; i < ranked.length; i += ORDER_UPDATE_CHUNK_SIZE) {
    const chunk = ranked.slice(i, i + ORDER_UPDATE_CHUNK_SIZE);

    const cases = chunk.map(() => 'WHEN ? THEN ?').join(' ');
    const casesBindings = chunk.flatMap((row) => [row.id, row.order]);
    const ids = chunk.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(', ');

    await db
      .getConnection()
      .raw(`UPDATE ?? SET ?? = CASE id ${cases} END WHERE id IN (${placeholders})`, [
        tableName,
        columnName,
        ...casesBindings,
        ...ids,
      ])
      .transacting(trx);
  }
};

/**
 * Clean the order columns by ensuring the order value are continuous (ex: 1, 2, 3 and not 1, 5, 10)
 */
const cleanOrderColumns = async ({
  id,
  attribute,
  db,
  inverseRelIds = [],
  transaction: trx,
}: {
  id?: ID;
  attribute: Relation.Bidirectional;
  db: Database;
  inverseRelIds?: ID[];
  transaction?: Knex.Transaction;
}) => {
  if (
    !(hasOrderColumn(attribute) && id) &&
    !(hasInverseOrderColumn(attribute) && !isEmpty(inverseRelIds))
  ) {
    return;
  }

  const { joinTable } = attribute;
  const { joinColumn, inverseJoinColumn, orderColumnName, inverseOrderColumnName } = joinTable;

  /**
  UPDATE :joinTable: as a,
  (
    SELECT
      id,
      ROW_NUMBER() OVER ( PARTITION BY :joinColumn: ORDER BY :orderColumn:) AS src_order,
    FROM :joinTable:
    WHERE :joinColumn: = :id
  ) AS b
  SET :orderColumn: = b.src_order
  WHERE b.id = a.id;
  */
  const updateOrderColumn = async () => {
    if (!hasOrderColumn(attribute) || !id) {
      return;
    }

    const selectRowsToOrder = (joinTableName: string) =>
      db
        .connection(joinTableName)
        .select('id')
        .rowNumber('src_order', orderColumnName, joinColumn.name)
        .where(joinColumn.name, id)
        .toSQL();

    switch (strapi.db.dialect.client) {
      case 'mysql': {
        // Here it's MariaDB and MySQL 8
        // Lock the rows in primary-key order inside the current transaction, rank them in
        // memory and apply the ranking with chunked single-table UPDATEs (Galera-safe).
        const rows: { id: ID; [key: string]: OrderValue }[] = await db
          .connection(joinTable.name)
          .select('id', orderColumnName)
          .where(joinColumn.name, id)
          .orderBy('id')
          .forUpdate()
          .transacting(trx);

        const ranked = [...rows]
          .sort(
            (a, b) =>
              compareOrderValues(a[orderColumnName], b[orderColumnName]) || compareIds(a.id, b.id)
          )
          .map((row, index) => ({ id: row.id, order: index + 1 }));

        await applyMysqlOrderUpdates({
          db,
          tableName: joinTable.name,
          columnName: orderColumnName,
          ranked,
          transaction: trx,
        });

        break;
      }
      default: {
        const joinTableName = addSchema(db, joinTable.name);
        const select = selectRowsToOrder(joinTableName);

        // raw query as knex doesn't allow updating from a subquery
        await db.connection
          .raw(
            `UPDATE ?? as a
            SET ?? = b.src_order
            FROM ( ${select.sql} ) AS b
            WHERE b.id = a.id`,
            [joinTableName, orderColumnName, ...select.bindings]
          )
          .transacting(trx);
      }
    }
  };

  /**
  UPDATE :joinTable: as a,
  (
    SELECT
      id,
      ROW_NUMBER() OVER ( PARTITION BY :inverseJoinColumn: ORDER BY :inverseOrderColumn:) AS inv_order
    FROM :joinTable:
    WHERE :inverseJoinColumn: IN (:inverseRelIds)
  ) AS b
  SET :inverseOrderColumn: = b.inv_order
  WHERE b.id = a.id;
  */
  const updateInverseOrderColumn = async () => {
    if (!hasInverseOrderColumn(attribute) || isEmpty(inverseRelIds)) return;

    const selectRowsToOrder = (joinTableName: string) =>
      db
        .connection(joinTableName)
        .select('id')
        .rowNumber('inv_order', inverseOrderColumnName, inverseJoinColumn.name)
        .whereIn(inverseJoinColumn.name, inverseRelIds)
        .toSQL();

    switch (strapi.db.dialect.client) {
      case 'mysql': {
        // Here it's MariaDB and MySQL 8
        // Lock the rows in primary-key order inside the current transaction, rank them in
        // memory per partition and apply the ranking with chunked single-table UPDATEs
        // (Galera-safe).
        const rows: { id: ID; [key: string]: OrderValue }[] = await db
          .connection(joinTable.name)
          .select('id', inverseJoinColumn.name, inverseOrderColumnName)
          .where(inverseJoinColumn.name, 'in', inverseRelIds)
          .orderBy('id')
          .forUpdate()
          .transacting(trx);

        const counters = new Map<string, number>();
        const ranked = [...rows]
          .sort(
            (a, b) =>
              compareIds(a[inverseJoinColumn.name] as ID, b[inverseJoinColumn.name] as ID) ||
              compareOrderValues(a[inverseOrderColumnName], b[inverseOrderColumnName]) ||
              compareIds(a.id, b.id)
          )
          .map((row) => {
            const partition = String(row[inverseJoinColumn.name]);
            const next = (counters.get(partition) ?? 0) + 1;
            counters.set(partition, next);
            return { id: row.id, order: next };
          });

        await applyMysqlOrderUpdates({
          db,
          tableName: joinTable.name,
          columnName: inverseOrderColumnName,
          ranked,
          transaction: trx,
        });

        break;
      }
      default: {
        const joinTableName = addSchema(db, joinTable.name);
        const select = selectRowsToOrder(joinTableName);

        // raw query as knex doesn't allow updating from a subquery
        await db.connection
          .raw(
            `UPDATE ?? as a
            SET ?? = b.inv_order
            FROM ( ${select.sql} ) AS b
            WHERE b.id = a.id`,
            [joinTableName, inverseOrderColumnName, ...select.bindings]
          )
          .transacting(trx);
      }
    }
  };

  // Run updates in a deterministic order to avoid lock cycles on the same join table.
  await updateOrderColumn();
  await updateInverseOrderColumn();
};

export {
  deletePreviousOneToAnyRelations,
  deletePreviousAnyToOneRelations,
  deleteRelations,
  cleanOrderColumns,
};
