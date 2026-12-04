import { map, isEmpty } from 'lodash';
import { sql, type SQL } from 'drizzle-orm';

import {
  isBidirectional,
  isOneToAny,
  isManyToAny,
  isAnyToOne,
  hasOrderColumn,
  hasInverseOrderColumn,
} from '../metadata';
import { createQueryBuilder } from '../query';
import type { Transaction } from '../connection';
import { ref } from '../utils/sql';
import type { Database } from '..';
import type { ID, Relation, Model } from '../types';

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

  // Every row of the document that `id` belongs to
  return sql`(select ${sql.identifier('id')} from ${strapi.db.table(tableName)} where ${sql.identifier(
    'document_id'
  )} in (select ${sql.identifier('document_id')} from ${strapi.db.table(
    tableName
  )} where ${sql.identifier('id')} = ${id}))`;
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
  transaction?: Transaction;
}) => {
  if (!(isBidirectional(attribute) && isOneToAny(attribute))) {
    throw new Error(
      'deletePreviousOneToAnyRelations can only be called for bidirectional oneToAny relations'
    );
  }
  const { joinTable } = attribute;
  const { joinColumn, inverseJoinColumn } = joinTable;

  await createQueryBuilder(joinTable.name, db)
    .delete()
    .where({
      // Exclude the ids of the current document
      [joinColumn.name]: { $notIn: getDocumentSiblingIdsQuery(joinColumn.referencedTable!, id) },
      // Include all the ids that are being connected
      [inverseJoinColumn.name]: { $in: relIdsToadd },
    })
    .where(joinTable.on || {})
    .transacting(trx)
    .execute();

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
  transaction?: Transaction;
}) => {
  const { joinTable } = attribute;
  const { joinColumn, inverseJoinColumn } = joinTable;
  if (!isAnyToOne(attribute)) {
    throw new Error('deletePreviousAnyToOneRelations can only be called for anyToOne relations');
  }
  // handling manyToOne
  if (isManyToAny(attribute)) {
    // if the database integrity was not broken relsToDelete is supposed to be of length 1
    const relsToDelete = await createQueryBuilder(joinTable.name, db)
      .select(inverseJoinColumn.name)
      .where({
        [joinColumn.name]: id,
        [inverseJoinColumn.name]: {
          $notIn: getDocumentSiblingIdsQuery(inverseJoinColumn.referencedTable!, relIdToadd),
        },
      })
      .where(joinTable.on || {})
      .transacting(trx)
      .execute<Record<string, ID>[]>({ mapResults: false });

    const relIdsToDelete = map(relsToDelete, inverseJoinColumn.name);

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
    await createQueryBuilder(joinTable.name, db)
      .delete()
      .where({
        [joinColumn.name]: id,
        // Exclude the ids of the current document
        [inverseJoinColumn.name]: {
          $notIn: getDocumentSiblingIdsQuery(inverseJoinColumn.referencedTable!, relIdToadd),
        },
      })
      .where(joinTable.on || {})
      .transacting(trx)
      .execute();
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
  transaction?: Transaction;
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
      const batchToDelete: { id: ID }[] = await createQueryBuilder(joinTable.name, db)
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

      const batchIds = map(batchToDelete, inverseJoinColumn.name);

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
  transaction?: Transaction;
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

    await renumber(db, trx, {
      table: joinTable.name,
      orderColumn: orderColumnName,
      partitionColumn: joinColumn.name,
      alias: 'src_order',
      where: sql`${sql.identifier(joinColumn.name)} = ${id}`,
    });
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

    await renumber(db, trx, {
      table: joinTable.name,
      orderColumn: inverseOrderColumnName,
      partitionColumn: inverseJoinColumn.name,
      alias: 'inv_order',
      where: sql`${sql.identifier(inverseJoinColumn.name)} in (${sql.join(
        inverseRelIds.map((relId) => sql`${relId}`),
        sql`, `
      )})`,
    });
  };

  // Run updates in a deterministic order to avoid lock cycles on the same join table.
  await updateOrderColumn();
  await updateInverseOrderColumn();
};

/**
 * Sets `orderColumn` to 1, 2, 3... within each `partitionColumn` value, keeping the current order,
 * for the rows matching `where`.
 */
const renumber = async (
  db: Database,
  trx: Transaction | undefined,
  {
    table,
    orderColumn,
    partitionColumn,
    alias,
    where,
  }: { table: string; orderColumn: string; partitionColumn: string; alias: string; where: SQL }
) => {
  const select = sql`select ${sql.identifier('id')}, row_number() over (partition by ${sql.identifier(
    partitionColumn
  )} order by ${sql.identifier(orderColumn)}) as ${sql.identifier(alias)} from ${db.table(
    table
  )} where ${where}`;

  const statement =
    db.dialect.client === 'mysql'
      ? // Here it's MariaDB and MySQL 8
        sql`UPDATE ${db.table(table)} as a, ( ${select} ) AS b SET ${ref(`a.${orderColumn}`)} = ${ref(
          `b.${alias}`
        )} WHERE b.id = a.id`
      : sql`UPDATE ${db.table(table)} as a SET ${sql.identifier(orderColumn)} = ${ref(
          `b.${alias}`
        )} FROM ( ${select} ) AS b WHERE b.id = a.id`;

  await (trx ?? db.getExecutor()).execute(statement);
};

export {
  renumber,
  deletePreviousOneToAnyRelations,
  deletePreviousAnyToOneRelations,
  deleteRelations,
  cleanOrderColumns,
};
