/**
 * NOTE: This migration avoids using the `identifiers` utility.
 * As the `5.0.0-01-convert-identifiers-long-than-max-length`
 * migration does not convert the `localizations` join tables, as they are not
 * tables that exist anymore in v5 and are not in the db metadata.
 *
 * This migration therefore relies on the fact that those tables still exist, and
 * references them directly.
 *
 * Database join table name: `categories_localizations_links`
 * Actual `identifiers` returned join table name: `categories_localizations_lnk`
 *
 */
import { createId } from '@paralleldrive/cuid2';
import { snakeCase } from 'lodash';
import type { Migration } from '../common';
import { createHeartbeatLogger, type HeartbeatLogger } from '../heartbeat';
import type { Database } from '../..';
import type { Meta } from '../../metadata';
import type { Transaction } from '../../connection';
import * as ddl from '../../schema/ddl';
import { sql } from '../../utils/sql';

const col = (name: string) => sql.identifier(name);

function getBatchSize(db: Database, defaultSize: number = 1000): number {
  return db.dialect.client === 'sqlite' ? Math.min(defaultSize, 250) : defaultSize;
}

// Union-find (disjoint-set) helpers used to cluster localization-linked rows in memory.
// Path-compressing `find` keeps repeated lookups close to O(1) amortized.
const find = (parent: Map<number, number>, start: number): number => {
  let current = start;
  while (parent.get(current) !== current) {
    parent.set(current, parent.get(parent.get(current) as number) as number);
    current = parent.get(current) as number;
  }
  return current;
};

const union = (parent: Map<number, number>, a: number, b: number): void => {
  const rootA = find(parent, a);
  const rootB = find(parent, b);
  if (rootA !== rootB) {
    parent.set(rootA, rootB);
  }
};

// Migrate document ids for tables that have localizations
//
// This clusters rows in memory (via union-find) instead of discovering one cluster at a
// time through a `LIMIT 1` query. The previous implementation re-ran a query that scans
// the whole table (filtered by `document_id IS NULL`, a column with no index at this point
// in the migration) once per cluster, which is roughly O(n) discovery queries each doing
// an O(n) scan — effectively O(n^2) for a table with n rows. For tables with many rows
// and/or many locales this could take hours or longer without making visible progress.
// See https://github.com/strapi/strapi/issues/23812, 23517, 25231.
//
// This also fixes a correctness gap: the original query only follows *direct* links
// (one hop), so a chain of locale links (A<->B, B<->C, but no direct A<->C row) could be
// split across two document ids instead of clustered together. Union-find naturally
// follows transitive links. See https://github.com/strapi/strapi/issues/20948, 24544.
//
// Retry-safety: a previous run can crash between clusters, leaving some rows in a
// locale group already assigned a document_id while their siblings are still NULL. On
// retry those NULL rows must adopt the sibling's existing document_id instead of minting
// a fresh one, or a document that used to be one splits into two. To support this, the
// link fetch and the clustering below include already-migrated neighbor rows, not just
// pending ones — but only pending (NULL) rows are ever written.
const migrateDocumentIdsWithLocalizations = async (
  db: Database,
  trx: Transaction,
  meta: Meta,
  heartbeat: HeartbeatLogger
) => {
  const singularName = meta.singularName.toLowerCase();
  const joinColumn = snakeCase(`${singularName}_id`);
  const inverseJoinColumn = snakeCase(`inv_${singularName}_id`);
  const joinTableName = snakeCase(`${meta.tableName}_localizations_links`);
  const batchSize = getBatchSize(db);
  const table = db.table(meta.tableName);

  const pendingIds: number[] = (
    await trx.execute<{ id: number }>(
      sql`select ${col('id')} from ${table} where ${col('document_id')} is null`
    )
  ).rows.map((row) => row.id);

  if (pendingIds.length === 0) {
    return;
  }

  const pendingIdSet = new Set(pendingIds);

  // Fetch every link touching a pending id, on *either* side of the join — a pending
  // row's sibling may already be migrated, in which case it appears as the other column.
  // Batched because passing all ids in a single `whereIn` can exceed the database
  // driver's bound-parameter limit on large tables.
  const links: Array<Record<string, number>> = [];
  for (let i = 0; i < pendingIds.length; i += batchSize) {
    const idChunk = pendingIds.slice(i, i + batchSize);
    const { rows: chunkLinks } = await trx.execute<Record<string, number>>(
      sql`select ${col(joinColumn)}, ${col(inverseJoinColumn)} from ${db.table(
        joinTableName
      )} where ${col(joinColumn)} in ${idChunk} or ${col(inverseJoinColumn)} in ${idChunk}`
    );
    links.push(...chunkLinks);
  }

  // Ids referenced by a link that aren't pending are already-migrated neighbors — look up
  // their document_id so a retry can adopt it instead of minting a new one.
  const neighborIds = new Set<number>();
  for (const link of links) {
    const a = link[joinColumn];
    const b = link[inverseJoinColumn];
    if (!pendingIdSet.has(a)) neighborIds.add(a);
    if (!pendingIdSet.has(b)) neighborIds.add(b);
  }

  const existingDocumentIds = new Map<number, string>();
  const neighborIdList = [...neighborIds];
  for (let i = 0; i < neighborIdList.length; i += batchSize) {
    const idChunk = neighborIdList.slice(i, i + batchSize);
    const { rows } = await trx.execute<{ id: number; document_id: string | null }>(
      sql`select ${col('id')}, ${col('document_id')} from ${table} where ${col('id')} in ${idChunk}`
    );
    for (const row of rows) {
      if (row.document_id) {
        existingDocumentIds.set(row.id, row.document_id);
      }
    }
  }

  const parent = new Map<number, number>();
  for (const id of pendingIds) {
    parent.set(id, id);
  }
  for (const id of neighborIds) {
    parent.set(id, id);
  }
  for (const link of links) {
    const a = link[joinColumn];
    const b = link[inverseJoinColumn];
    if (parent.has(a) && parent.has(b)) {
      union(parent, a, b);
    }
  }

  const clusters = new Map<number, number[]>();
  for (const id of parent.keys()) {
    const root = find(parent, id);
    const cluster = clusters.get(root);
    if (cluster) {
      cluster.push(id);
    } else {
      clusters.set(root, [id]);
    }
  }

  // Group pending writes by target document_id — one write per cluster instead of one
  // per row shrinks the window for a crash to leave a cluster half-written.
  const writeGroups = new Map<string, number[]>();
  for (const members of clusters.values()) {
    const existingIdsInCluster = new Set<string>();
    for (const id of members) {
      const existing = existingDocumentIds.get(id);
      if (existing) {
        existingIdsInCluster.add(existing);
      }
    }

    // A cluster normally carries at most one existing document_id. More than one means an
    // earlier inconsistent partial write — unify onto a single deterministic id rather
    // than minting a third.
    const documentId =
      existingIdsInCluster.size > 0 ? [...existingIdsInCluster].sort()[0] : createId();

    const pendingMembers = members.filter((id) => pendingIdSet.has(id));
    if (pendingMembers.length > 0) {
      // Two distinct clusters resolving to the same document_id is only possible via a
      // cuid collision, but merge rather than overwrite so neither group's writes vanish.
      const existingGroup = writeGroups.get(documentId);
      if (existingGroup) {
        existingGroup.push(...pendingMembers);
      } else {
        writeGroups.set(documentId, pendingMembers);
      }
    }
  }

  const groupEntries = [...writeGroups.entries()];
  let processed = 0;
  for (let i = 0; i < groupEntries.length; i += batchSize) {
    const slice = groupEntries.slice(i, i + batchSize);
    await Promise.all(
      slice.map(([documentId, ids]) =>
        trx.execute(
          sql`update ${table} set ${col('document_id')} = ${documentId} where ${col(
            'id'
          )} in ${ids}`
        )
      )
    );
    processed += slice.reduce((sum, [, ids]) => sum + ids.length, 0);
    const rowsProcessed = processed;
    heartbeat.tick(
      (elapsedSeconds) =>
        `[document-id] still running (${elapsedSeconds}s) · ${meta.tableName} ${rowsProcessed}/${pendingIds.length} rows processed`
    );
  }
};

// Migrate document ids for tables that don't have localizations
const migrationDocumentIds = async (
  db: Database,
  trx: Transaction,
  meta: Meta,
  heartbeat: HeartbeatLogger
) => {
  const batchSize = getBatchSize(db);
  const table = db.table(meta.tableName);
  const total = Number(
    (
      await trx.execute<{ recordsLeft: number | string }>(
        sql`select count(*) as ${col('recordsLeft')} from ${table} where ${col(
          'document_id'
        )} is null`
      )
    ).rows[0].recordsLeft
  );
  let recordsLeft = total;
  while (recordsLeft > 0) {
    const currentBatchSize = recordsLeft < batchSize ? recordsLeft : batchSize;
    const updateRecords = (
      await trx.execute<{ id: number }>(
        sql`select ${col('id')} from ${table} where ${col('document_id')} is null limit ${sql.raw(
          String(Math.trunc(currentBatchSize))
        )}`
      )
    ).rows.map((item) => ({ id: item.id, document_id: createId() }));
    if (updateRecords.length === 0) {
      break;
    }
    // one statement per batch: set each row's new id with a CASE on the primary key
    const cases = sql.join(
      updateRecords.map((record) => sql`when ${record.id} then ${record.document_id}`),
      sql` `
    );
    await trx.execute(
      sql`update ${table} set ${col('document_id')} = case ${col('id')} ${cases} end where ${col(
        'id'
      )} in ${updateRecords.map((record) => record.id)}`
    );
    recordsLeft -= updateRecords.length;
    const processed = total - recordsLeft;
    heartbeat.tick(
      (elapsedSeconds) =>
        `[document-id] still running (${elapsedSeconds}s) · ${meta.tableName} ${processed}/${total}`
    );
  }
};

const isDuplicateColumnError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; errno?: number; message?: string };
  if (e.code === '42701') return true;
  if (e.errno === 1060) return true;
  if (typeof e.message === 'string' && /duplicate column/i.test(e.message)) return true;
  return false;
};

const createDocumentIdColumn = async (trx: Transaction, db: Database, tableName: string) => {
  const addColumn = ddl.addColumn(db, tableName, { name: 'document_id', type: 'string' });

  // MySQL commits DDL implicitly, which drops any savepoint: run the statement directly
  if (db.dialect.client !== 'postgres') {
    try {
      await trx.execute(addColumn);
    } catch (error) {
      if (!isDuplicateColumnError(error)) {
        throw error;
      }
    }
    return;
  }

  // A failed statement aborts a postgres transaction: run it in a savepoint
  const savepoint = await trx.savepoint();
  try {
    await savepoint.execute(addColumn);
    await savepoint.commit();
  } catch (error) {
    await savepoint.rollback();
    if (!isDuplicateColumnError(error)) {
      throw error;
    }
  }
};

const hasLocalizationsJoinTable = async (trx: Transaction, db: Database, tableName: string) => {
  const joinTableName = snakeCase(`${tableName}_localizations_links`);
  return ddl.hasTable(db, joinTableName, trx);
};

export const createdDocumentId: Migration = {
  name: '5.0.0-02-created-document-id',
  async up(trx, db) {
    const heartbeat = createHeartbeatLogger((message) => {
      db.logger.info(message);
    });

    for (const meta of db.metadata.values()) {
      const hasTable = await ddl.hasTable(db, meta.tableName, trx);

      if (!hasTable) {
        continue;
      }

      if ('documentId' in meta.attributes) {
        const hasDocumentIdColumn = await ddl.hasColumn(db, meta.tableName, 'document_id', trx);

        if (!hasDocumentIdColumn) {
          await createDocumentIdColumn(trx, db, meta.tableName);
        }

        if (await hasLocalizationsJoinTable(trx, db, meta.tableName)) {
          await migrateDocumentIdsWithLocalizations(db, trx, meta, heartbeat);
        } else {
          await migrationDocumentIds(db, trx, meta, heartbeat);
        }
      }
    }
  },
  async down() {
    throw new Error('not implemented');
  },
};
