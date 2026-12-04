/**
 * Migration overview
 * ===================
 * 1. Create bare draft rows for every published entry, cloning scalar fields and join-column
 *    foreign keys (no components, dynamic zones, or join-table relations yet).
 *    We do this with a single INSERT … SELECT per content type to avoid touching the document service for every single v4 entry.
 *
 * 2. Rewire all relations so the newly created drafts behave exactly like calling `documentService.discardDraft()`
 *    on every published entry:
 *      - Join-table relations (self, manyToMany, etc.) are copied in bulk.
 *      - Foreign keys (joinColumn relations) are updated so draft rows point to draft targets.
 *      - Component relations are copied while respecting the discard logic: each draft gets its own component instance,
 *        and the component’s relations (including nested components) are remapped to draft targets.
 *
 * 3. Components are duplicated at the database layer (new component rows + join-table rows). We deliberately clone
 *    instead of sharing component IDs so that draft edits don’t mutate published data.
 *
 * Why we do it this way
 * ----------------------
 * • Efficiency: calling the document service per entry would issue several queries per relation/component. The SQL
 *   batches mirror the service’s behavior but execute in O(content types × batches), so the migration scales to
 *   millions of entries.

 * • Memory safety: any caches that track per-record information (component parent lookups, clone maps) are scoped to
 *   a single batch of 1,000 entries. Schema-level caches (component metadata, join table names) remain global because
 *   they’re tiny and reused.
 */

import type { UID } from '@strapi/types';
import { sql } from '@strapi/database';
import type { Database, Migration, Transaction } from '@strapi/database';
import { createId } from '@paralleldrive/cuid2';
import { contentTypes } from '@strapi/utils';
import createDebug from 'debug';
import {
  getComponentJoinTableName,
  getComponentJoinColumnEntityName,
  getComponentJoinColumnInverseName,
  getComponentTypeColumn,
  getDzJoinTableName,
} from '../../utils/transform-content-types-to-models';
import { serializeJsonColumns } from './serialize-json-columns';
import {
  and,
  assignments,
  column,
  columnList,
  equals,
  insertStatement,
  isIn,
  or,
  selectRows,
  type Row,
  type SQL,
} from '../../utils/sql';

type DocumentVersion = { documentId: string; locale: string };

/** A table name, schema-qualified on postgres */
const table = (tableName: string) => strapi.db.table(tableName);

/** `select * from table where ...` (optionally with an order by clause) */
const selectAll = (trx: Transaction, tableName: string, where: SQL, orderBy: SQL = sql``) =>
  selectRows(trx, sql`select * from ${table(tableName)} where ${where}${orderBy}`);

/** `delete from table where id = ?` */
const deleteById = (trx: Transaction, tableName: string, id: unknown) =>
  trx.execute(sql`delete from ${table(tableName)} where ${equals({ id })}`);

/** `update table set ... where id = ?`, returning the number of updated rows */
const updateById = async (trx: Transaction, tableName: string, id: unknown, values: Row) => {
  const { affectedRows } = await trx.execute(
    sql`update ${table(tableName)} set ${assignments(values)} where ${equals({ id })}`
  );
  return affectedRows;
};

type MetadataWithOptionalPrimaryKey = {
  primaryKey?: string | { columnName?: string; name?: string };
  attributes?: Record<string, unknown>;
};

const resolveComponentMetadataUidCandidates = (componentUid: string) => {
  if (componentUid.startsWith('component::')) {
    return [componentUid, componentUid.slice('component::'.length)];
  }

  return [componentUid, `component::${componentUid}`];
};

const getComponentMetadataByUid = (componentUid: string) => {
  for (const candidate of resolveComponentMetadataUidCandidates(componentUid)) {
    try {
      const meta = strapi.db.metadata.get(candidate);
      if (meta) {
        return meta;
      }
    } catch {
      continue;
    }
  }

  return null;
};

const DEFAULT_PRIMARY_KEY_COLUMN = 'id';

type AttributeWithPrimaryFlag = {
  columnName?: string;
  column?: {
    primary?: boolean;
  };
};

/**
 * Determines the primary-key column name for a schema, handling the various shapes
 * metadata can take (string, object, attribute flag) and defaulting to `id`.
 */
const resolvePrimaryKeyColumn = (meta: MetadataWithOptionalPrimaryKey): string => {
  const { primaryKey } = meta;

  if (typeof primaryKey === 'string' && primaryKey) {
    return primaryKey;
  }

  if (primaryKey && typeof primaryKey === 'object') {
    const pkObject = primaryKey as { columnName?: string; name?: string };

    const columnName = pkObject.columnName;
    if (typeof columnName === 'string' && columnName) {
      return columnName;
    }

    const name = pkObject.name;
    if (typeof name === 'string' && name) {
      return name;
    }
  }

  const attributes = meta.attributes ?? {};
  for (const [attributeName, attribute] of Object.entries(attributes)) {
    const normalizedAttribute = attribute as AttributeWithPrimaryFlag | undefined;

    if (!normalizedAttribute) {
      continue;
    }

    const { column } = normalizedAttribute;
    if (column?.primary === true) {
      if (typeof normalizedAttribute.columnName === 'string' && normalizedAttribute.columnName) {
        return normalizedAttribute.columnName;
      }

      return attributeName;
    }
  }

  return DEFAULT_PRIMARY_KEY_COLUMN;
};

/**
 * Check if the model has draft and publish enabled.
 */
const hasDraftAndPublish = async (trx: Transaction, meta: any) => {
  const hasTable = await strapi.db.hasTable(meta.tableName, trx);

  if (!hasTable) {
    return false;
  }

  const uid = meta.uid as UID.ContentType;
  const model = strapi.getModel(uid);
  const hasDP = contentTypes.hasDraftAndPublish(model);
  if (!hasDP) {
    return false;
  }

  return true;
};

/**
 * Join-column relations that are persisted on the row (e.g. createdBy), excluding virtual
 * relations such as i18n `localizations` which reuse `document_id` and are not DB-owned.
 */
const isPersistedJoinColumnRelation = (attribute: any) =>
  attribute?.type === 'relation' &&
  !attribute.unstable_virtual &&
  attribute.joinColumn &&
  !attribute.joinTable;

/**
 * Column names copied when cloning a published row into a draft (stage 1).
 * Scalars plus persisted join-column FKs; deduped so virtual relations cannot repeat columns.
 */
const getPublishedToDraftCloneColumns = (meta: { attributes: Record<string, unknown> }) => {
  const seen = new Set<string>();
  const columns: string[] = [];

  const addColumn = (columnName: string | undefined) => {
    if (!columnName || columnName === 'id' || seen.has(columnName)) {
      return;
    }
    seen.add(columnName);
    columns.push(columnName);
  };

  for (const attribute of Object.values(meta.attributes) as any[]) {
    if (contentTypes.isScalarAttribute(attribute)) {
      addColumn(attribute.columnName);
      continue;
    }

    if (isPersistedJoinColumnRelation(attribute)) {
      addColumn(attribute.joinColumn.name);
    }
  }

  return columns;
};

/**
 * Copy published entries to draft rows, cloning scalar fields and join-column foreign keys.
 * Components, dynamic zones, and join-table relations are handled in later stages.
 */
async function copyPublishedEntriesToDraft({
  db,
  trx,
  uid,
}: {
  db: Database;
  trx: Transaction;
  uid: string;
}) {
  const meta = db.metadata.get(uid);

  const columnsToCopy = getPublishedToDraftCloneColumns(meta);

  /**
   * Query to copy the published entries into draft entries.
   *
   * INSERT INTO tableName (columnName1, columnName2, columnName3, ...)
   * SELECT columnName1, columnName2, columnName3, ...
   * FROM tableName
   */
  // NOTE: `published_at` references Strapi's built-in system column. It never gets shortened by
  // the identifier migration (5.0.0-01-convert-identifiers-long-than-max-length) so we can safely
  // compare/use it directly here.
  const selectedColumns = sql.join(
    columnsToCopy.map((att: string) =>
      att === 'published_at' ? sql`NULL as ${column('published_at')}` : column(att)
    ),
    sql`, `
  );

  await trx.execute(
    sql`insert into ${table(meta.tableName)} (${columnList(columnsToCopy)}) select ${selectedColumns} from ${table(
      meta.tableName
    )} where ${column('published_at')} is not null`
  );
}

/**
 * Orchestrates the relation cloning pipeline for a single content type. We duplicate
 * every category of relation (self, inbound, outbound, components) using direct SQL so
 * the migration can scale without calling `discardDraft` entry by entry.
 */
async function copyRelationsToDrafts({
  db,
  trx,
  uid,
}: {
  db: Database;
  trx: Transaction;
  uid: string;
}) {
  const meta = db.metadata.get(uid);
  if (!meta) {
    return;
  }

  // Create mapping from published entry ID to draft entry ID
  const publishedToDraftMap = await buildPublishedToDraftMap({ trx, uid, meta });

  if (!publishedToDraftMap || publishedToDraftMap.size === 0) {
    return;
  }

  // Copy relations for this content type
  await copyRelationsForContentType({
    trx,
    uid,
    publishedToDraftMap,
  });

  // Copy relations from other content types that target this content type
  await copyRelationsFromOtherContentTypes({
    trx,
    uid,
    publishedToDraftMap,
  });

  // Copy relations from this content type that target other content types (category 3)
  await copyRelationsToOtherContentTypes({
    trx,
    uid,
    publishedToDraftMap,
  });

  // Copy component relations from published entries to draft entries
  await copyComponentRelations({
    trx,
    uid,
    publishedToDraftMap,
  });

  // (1) Media: one shared table owned by upload plugin; we are the "related" side (related_id).
  //    Copy rows so draft entity ids get the same file links as their published pair.
  await copyMediaMorphToDraftsForContentType({ trx, uid, publishedToDraftMap });

  // (2) Other morph: per-attribute tables where we are the "source" side (join column = our entity id).
  //    Copy rows so draft entity ids get the same polymorphic links. Skips upload table by name.
  await copySourceSideMorphRelationsForContentType({ trx, uid, publishedToDraftMap });
}

/**
 * Returns the upload plugin's morph join table info (e.g. files_related_morphs) if present.
 * This is the single table used by all media fields across content types and components.
 */
function getUploadMorphTableInfo(): {
  tableName: string;
  joinColumnName: string;
  relatedIdColumnName: string;
  relatedTypeColumnName: string;
} | null {
  const fileMeta = strapi.db.metadata.get('plugin::upload.file');
  if (!fileMeta?.attributes) {
    return null;
  }
  const relatedAttr = (fileMeta.attributes as Record<string, any>).related;
  const joinTable = relatedAttr?.joinTable;
  const morphColumn = joinTable?.morphColumn ?? relatedAttr?.morphColumn;

  if (!joinTable?.name || !joinTable?.joinColumn?.name || !morphColumn) {
    return null;
  }

  return {
    tableName: joinTable.name,
    joinColumnName: joinTable.joinColumn.name,
    relatedIdColumnName: morphColumn.idColumn.name,
    relatedTypeColumnName: morphColumn.typeColumn.name,
  };
}

/**
 * Unified morph copy: duplicate rows in a morph join table, rewriting one column from original ids to draft ids.
 * Used for both (1) media: upload table, we are "related" side, filter by related_type; (2) other morph: we are "source" side, no filter.
 * @param columnToRewrite - the column that holds our entity id (related_id in upload table, entity_id in source-side tables).
 * @param filter - optional: only copy rows where filter.column = filter.value (e.g. related_type = uid for media).
 */
async function copyMorphRowsByIdMap({
  trx,
  tableName,
  columnToRewrite,
  idMap,
  filter,
  contextReason,
}: {
  trx: Transaction;
  tableName: string;
  columnToRewrite: string;
  idMap: Map<number, number>;
  filter?: { column: string; value: string };
  contextReason: string;
}) {
  if (idMap.size === 0) return;
  const hasTable = await ensureTableExists(trx, tableName);
  if (!hasTable) return;
  const originalIds = Array.from(idMap.keys());
  const chunks = chunkArray(originalIds, getBatchSize(trx, 500));
  for (const chunk of chunks) {
    const conditions = [isIn(columnToRewrite, chunk)];
    if (filter) {
      conditions.push(equals({ [filter.column]: filter.value }));
    }
    const rows = await selectAll(trx, tableName, and(...conditions));
    if (rows.length === 0) continue;
    const toInsert: Array<Record<string, any>> = [];
    for (const row of rows) {
      const originalId = normalizeId(row[columnToRewrite]);
      if (originalId == null) continue;
      const newId = idMap.get(originalId);
      if (newId == null) continue;
      const { id: _id, ...rest } = row;
      toInsert.push({ ...rest, [columnToRewrite]: newId });
    }
    if (toInsert.length > 0) {
      await insertRelationsWithDuplicateHandling({
        trx,
        tableName,
        relations: toInsert,
        context: { reason: contextReason, tableName },
      });
    }
  }
}

/**
 * Same as copyMorphRowsByIdMap but for (originalId, draftId) pairs when one original can map to multiple drafts (e.g. cloned components).
 */
async function copyMorphRowsByPairs({
  trx,
  tableName,
  columnToRewrite,
  pairs,
  filter,
  contextReason,
}: {
  trx: Transaction;
  tableName: string;
  columnToRewrite: string;
  pairs: Array<{ originalId: number; draftId: number }>;
  filter?: { column: string; value: string };
  contextReason: string;
}) {
  if (pairs.length === 0) return;
  const hasTable = await ensureTableExists(trx, tableName);
  if (!hasTable) return;
  const originalIds = [...new Set(pairs.map((p) => p.originalId))];
  const chunks = chunkArray(originalIds, getBatchSize(trx, 500));
  for (const chunk of chunks) {
    const conditions = [isIn(columnToRewrite, chunk)];
    if (filter) {
      conditions.push(equals({ [filter.column]: filter.value }));
    }
    const rows = await selectAll(trx, tableName, and(...conditions));
    if (rows.length === 0) continue;
    const toInsert: Array<Record<string, any>> = [];
    for (const row of rows) {
      const originalId = normalizeId(row[columnToRewrite]);
      if (originalId == null) continue;
      const draftIds = pairs.filter((p) => p.originalId === originalId).map((p) => p.draftId);
      for (const draftId of draftIds) {
        const { id: _id, ...rest } = row;
        toInsert.push({ ...rest, [columnToRewrite]: draftId });
      }
    }
    if (toInsert.length > 0) {
      await insertRelationsWithDuplicateHandling({
        trx,
        tableName,
        relations: toInsert,
        context: { reason: contextReason, tableName },
      });
    }
  }
}

type ClonedComponentPairsCache = Map<string, Map<string, number>>;

const recordClonedComponentPair = (
  clonedComponentPairsCache: ClonedComponentPairsCache | undefined,
  componentUid: string,
  originalId: number,
  draftId: number
) => {
  if (!clonedComponentPairsCache) {
    return;
  }

  let pairMap = clonedComponentPairsCache.get(componentUid);
  if (!pairMap) {
    pairMap = new Map();
    clonedComponentPairsCache.set(componentUid, pairMap);
  }

  pairMap.set(`${originalId}:${draftId}`, draftId);
};

/** Copy media morph rows for this content type (upload table; we are the "related" side). */
async function copyMediaMorphToDraftsForContentType({
  trx,
  uid,
  publishedToDraftMap,
}: {
  trx: Transaction;
  uid: string;
  publishedToDraftMap: Map<number, number>;
}) {
  const morphInfo = getUploadMorphTableInfo();
  if (!morphInfo) return;
  await copyMorphRowsByIdMap({
    trx,
    tableName: morphInfo.tableName,
    columnToRewrite: morphInfo.relatedIdColumnName,
    idMap: publishedToDraftMap,
    filter: {
      column: morphInfo.relatedTypeColumnName,
      value: uid,
    },
    contextReason: 'media-morph-draft',
  });
}

/** Copy source-side morph rows for this content type (per-attribute tables; we are the "source" side). */
async function copySourceSideMorphRelationsForContentType({
  trx,
  uid,
  publishedToDraftMap,
}: {
  trx: Transaction;
  uid: string;
  publishedToDraftMap: Map<number, number>;
}) {
  const meta = strapi.db.metadata.get(uid);
  if (!meta) return;
  const uploadMorph = getUploadMorphTableInfo();
  const uploadTableName = uploadMorph?.tableName ?? null;

  for (const attribute of Object.values(meta.attributes) as any[]) {
    if (attribute.type !== 'relation' || !attribute.joinTable?.morphColumn) continue;
    const joinTable = attribute.joinTable;
    if (joinTable.name === uploadTableName) continue;
    // Dynamic zones are represented as morph relations in DB metadata, but their rows live in
    // the shared component join table (`*_cmps`) and are already handled by copyComponentRelations.
    if (joinTable.name.includes('_cmps')) continue;
    const sourceColumnName = joinTable.joinColumn?.name;
    if (!sourceColumnName) continue;

    await copyMorphRowsByIdMap({
      trx,
      tableName: joinTable.name,
      columnToRewrite: sourceColumnName,
      idMap: publishedToDraftMap,
      contextReason: 'source-side-morph-draft',
    });
  }
}

/**
 * Copy source-side morph relations for cloned components (each component type's morph attributes).
 */
async function copySourceSideMorphRelationsForClonedComponents({
  trx,
  clonedComponentPairsCache,
}: {
  trx: Transaction;
  clonedComponentPairsCache: ClonedComponentPairsCache;
}) {
  const uploadMorph = getUploadMorphTableInfo();
  const uploadTableName = uploadMorph?.tableName ?? null;

  for (const [componentType, cloneMap] of clonedComponentPairsCache.entries()) {
    let componentMeta: any;
    try {
      componentMeta = getComponentMetadataByUid(componentType);
    } catch {
      continue;
    }
    for (const attribute of Object.values(componentMeta.attributes || {}) as any[]) {
      if (attribute.type !== 'relation' || !attribute.joinTable?.morphColumn) continue;
      const joinTable = attribute.joinTable;
      if (joinTable.name === uploadTableName) continue;
      // Component dynamic zones also use `*_cmps` join tables and are cloned recursively.
      // Copying them here would reinsert original component ids and create shared draft/published rows.
      if (joinTable.name.includes('_cmps')) continue;
      const sourceColumnName = joinTable.joinColumn?.name;
      if (!sourceColumnName) continue;

      const pairs: Array<{ originalId: number; draftId: number }> = [];
      for (const [key, newComponentId] of cloneMap.entries()) {
        const originalId = Number(key.split(':')[0]);
        if (!Number.isNaN(originalId)) {
          pairs.push({ originalId, draftId: newComponentId });
        }
      }
      if (pairs.length > 0) {
        await copyMorphRowsByPairs({
          trx,
          tableName: joinTable.name,
          columnToRewrite: sourceColumnName,
          pairs,
          contextReason: 'source-side-morph-draft-pairs',
        });
      }
    }
  }
}

/**
 * Splits large input arrays into smaller batches so we can run SQL queries without
 * hitting parameter limits (SQLite) or payload limits (MySQL/Postgres).
 */
function chunkArray<T>(array: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += chunkSize) {
    chunks.push(array.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Bulk-load existing relation rows for (sourceId, newTargetId) pairs so we can avoid
 * per-row SELECTs when deciding update vs delete.
 */
async function buildExistingRelationMap({
  trx,
  tableName,
  sourceColumnName,
  targetColumnName,
  updates,
  batchSize,
}: {
  trx: Transaction;
  tableName: string;
  sourceColumnName: string;
  targetColumnName: string;
  updates: Array<{ sourceId: number; newTargetId: number }>;
  batchSize: number;
}): Promise<Map<string, number>> {
  const existingMap = new Map<string, number>();
  if (updates.length === 0) {
    return existingMap;
  }

  const queryChunks = chunkArray(updates, batchSize);
  for (const chunk of queryChunks) {
    const rows = await selectRows(
      trx,
      sql`select ${columnList(['id', sourceColumnName, targetColumnName])} from ${table(
        tableName
      )} where ${or(
        chunk.map((update) =>
          equals({ [sourceColumnName]: update.sourceId, [targetColumnName]: update.newTargetId })
        )
      )}`
    );

    for (const row of rows) {
      const key = `${row[sourceColumnName]}_${row[targetColumnName]}`;
      existingMap.set(key, row.id);
    }
  }

  return existingMap;
}

/**
 * Chooses a safe batch size for bulk operations depending on the database engine,
 * falling back to smaller units on engines (notably SQLite) that have low limits.
 */
function getBatchSize(_trx: Transaction, defaultSize: number = 1000): number {
  const isSQLite = strapi.db.connection.client === 'sqlite';

  // SQLite documentation states that the maximum number of terms in a
  // compound SELECT statement is 500 by default.
  // See: https://www.sqlite.org/limits.html
  // We use 250 to be safe and account for other query complexity.
  return isSQLite ? Math.min(defaultSize, 250) : defaultSize;
}

/**
 * Applies stable ordering to join-table queries so cloning work is deterministic and
 * matches the ordering logic used by the entity service (important for tests and DZ order).
 */
const getJoinTableOrderBy = (joinTable: any, sourceColumnName: string): SQL => {
  const seenColumns = new Set<string>();
  const clauses: SQL[] = [];

  const enqueueColumn = (columnName?: string, direction: 'asc' | 'desc' = 'asc') => {
    if (!columnName || seenColumns.has(columnName)) {
      return;
    }

    seenColumns.add(columnName);
    clauses.push(sql`${column(columnName)} ${sql.raw(direction)}`);
  };

  enqueueColumn(sourceColumnName, 'asc');

  if (Array.isArray(joinTable?.orderBy)) {
    for (const clause of joinTable.orderBy) {
      if (!clause || typeof clause !== 'object') {
        continue;
      }

      const [column, direction] = Object.entries(clause)[0] ?? [];
      if (!column) {
        continue;
      }

      const normalizedDirection =
        typeof direction === 'string' && direction.toLowerCase() === 'desc' ? 'desc' : 'asc';
      enqueueColumn(column, normalizedDirection as 'asc' | 'desc');
    }
  }

  enqueueColumn(joinTable?.orderColumnName, 'asc');
  enqueueColumn(joinTable?.orderColumn, 'asc');
  enqueueColumn('id', 'asc');

  return sql` order by ${sql.join(clauses, sql`, `)}`;
};

/**
 * v4 join rows often only persisted order on one side of a bidirectional join table.
 * When cloning relations for draft rows, derive missing order values from the other side
 * so populate does not fall back to primary-key order.
 */
const assignMissingOrderColumnFromFallback = (
  relations: Array<Record<string, any>>,
  {
    orderColumn,
    fallbackOrderColumn,
    groupByColumn,
    tieBreakerColumn,
  }: {
    orderColumn: string;
    fallbackOrderColumn: string;
    groupByColumn: string;
    tieBreakerColumn?: string;
  }
) => {
  if (!orderColumn || !fallbackOrderColumn || relations.length === 0) {
    return relations;
  }

  const byGroup = new Map<string | number, Array<Record<string, any>>>();

  for (const relation of relations) {
    const groupId = relation[groupByColumn];
    const key = groupId ?? 'null';
    const group = byGroup.get(key);

    if (group) {
      group.push(relation);
    } else {
      byGroup.set(key, [relation]);
    }
  }

  for (const group of byGroup.values()) {
    if (!group.some((relation) => relation[orderColumn] == null)) {
      continue;
    }

    const sorted = [...group].sort((left, right) => {
      const leftOrder = left[fallbackOrderColumn];
      const rightOrder = right[fallbackOrderColumn];

      if (leftOrder != null && rightOrder != null) {
        if (leftOrder !== rightOrder) {
          return leftOrder - rightOrder;
        }
      } else if (leftOrder != null) {
        return -1;
      } else if (rightOrder != null) {
        return 1;
      }

      if (tieBreakerColumn) {
        const leftTie = normalizeId(left[tieBreakerColumn]) ?? left[tieBreakerColumn];
        const rightTie = normalizeId(right[tieBreakerColumn]) ?? right[tieBreakerColumn];

        if (leftTie != null && rightTie != null && leftTie !== rightTie) {
          return leftTie < rightTie ? -1 : 1;
        }
      }

      return 0;
    });

    sorted.forEach((relation, index) => {
      if (relation[orderColumn] == null) {
        relation[orderColumn] = index + 1;
      }
    });
  }

  return relations;
};

/**
 * Builds a stable key for join-table relations to detect duplicates.
 * Key format: sourceId::targetId::field::componentType
 */
const buildRelationKey = (
  relation: Record<string, any>,
  sourceColumnName: string,
  targetId: number | string | null
): string => {
  const sourceId = normalizeId(relation[sourceColumnName]) ?? relation[sourceColumnName];
  const fieldValue = 'field' in relation ? (relation.field ?? '') : '';
  const componentTypeValue = 'component_type' in relation ? (relation.component_type ?? '') : '';

  return `${sourceId ?? 'null'}::${targetId ?? 'null'}::${fieldValue}::${componentTypeValue}`;
};

/**
 * Queries existing relations from a join table and builds a set of keys for duplicate detection.
 */
async function getExistingRelationKeys({
  trx,
  joinTable,
  sourceColumnName,
  targetColumnName,
  filterIds,
  filterColumnName,
}: {
  trx: Transaction;
  joinTable: any;
  sourceColumnName: string;
  targetColumnName: string;
  filterIds: number[];
  filterColumnName?: string;
}): Promise<Set<string>> {
  const existingKeys = new Set<string>();
  const columnName = filterColumnName ?? sourceColumnName;

  if (filterIds.length === 0) {
    return existingKeys;
  }

  const idChunks = chunkArray(filterIds, getBatchSize(trx, 1000));
  for (const chunk of idChunks) {
    const existingRelations = await selectAll(
      trx,
      joinTable.name,
      isIn(columnName, chunk),
      getJoinTableOrderBy(joinTable, sourceColumnName)
    );

    for (const relation of existingRelations) {
      const targetId = normalizeId(relation[targetColumnName]) ?? relation[targetColumnName];
      const key = buildRelationKey(relation, sourceColumnName, targetId);
      existingKeys.add(key);
    }
  }

  return existingKeys;
}

/**
 * Inserts relations into a join table with database-specific duplicate handling.
 * Tries batch insert first, then falls back to individual inserts with conflict handling.
 */
async function insertRelationsWithDuplicateHandling({
  trx,
  tableName,
  relations,
  context = {},
}: {
  trx: Transaction;
  tableName: string;
  relations: Array<Record<string, any>>;
  context?: Record<string, any>;
}): Promise<void> {
  if (relations.length === 0) {
    return;
  }

  try {
    // Like knex's `batchInsert`, all the chunks are inserted in a savepoint: a duplicate rolls
    // them all back, and keeps the transaction usable on postgres for the fallback below.
    const savepoint = await trx.savepoint();
    try {
      const batchSize = getBatchSize(trx, 1000);
      for (const chunk of chunkArray(relations, batchSize)) {
        await savepoint.execute(insertStatement(strapi.db, tableName, chunk));
      }
    } catch (error) {
      await savepoint.rollback();
      throw error;
    }
    await savepoint.commit();
  } catch (error: any) {
    // If batch insert fails due to duplicates, try with conflict handling
    if (!isDuplicateEntryError(error)) {
      throw error;
    }

    if (strapi.db.connection.client === 'postgres') {
      for (const relation of relations) {
        try {
          await trx.execute(
            insertStatement(strapi.db, tableName, [relation], { ignoreDuplicates: true })
          );
        } catch (err: any) {
          if (err.code !== '23505' && !err.message?.includes('duplicate key')) {
            throw err;
          }
        }
      }
    } else {
      // MySQL and SQLite: use insertRowWithDuplicateHandling
      for (const relation of relations) {
        await insertRowWithDuplicateHandling(trx, tableName, relation, context);
      }
    }
  }
}

type ParentSchemaInfo = { uid: string; collectionName?: string };
type ComponentParentInstance = { uid: string; parentId: number | string };

const componentParentSchemasCache = new Map<string, ParentSchemaInfo[]>();
const joinTableExistsCache = new Map<string, boolean>();
const componentMetaCache = new Map<string, any>();

const SKIPPED_RELATION_SAMPLE_LIMIT = 5;

const supportsReturning = () => strapi.db.connection.client === 'postgres';

type SkippedRelationContext = {
  sourceUid: string;
  attributeName: string;
  targetUid?: string;
  joinTable?: string;
};

type SkippedRelationStatsEntry = SkippedRelationContext & {
  count: number;
  samples: Set<string>;
};

const skippedRelationStats = new Map<string, SkippedRelationStatsEntry>();

const DUPLICATE_ERROR_CODES = new Set(['23505', 'ER_DUP_ENTRY', 'SQLITE_CONSTRAINT_UNIQUE']);

const debug = createDebug('strapi::migration::discard-drafts');

/**
 * Converts arbitrary id values into numbers when possible so we can safely index into
 * mapping tables without worrying about string/number mismatches.
 */
const normalizeId = (value: any): number | null => {
  if (value == null) {
    return null;
  }

  const num = Number(value);

  if (Number.isNaN(num)) {
    return null;
  }

  return num;
};

/**
 * Wrapper around map lookups that first normalizes the provided identifier.
 */
const getMappedValue = <T>(map: Map<number, T> | null | undefined, key: any): T | undefined => {
  if (!map) {
    return undefined;
  }

  const normalized = normalizeId(key);

  if (normalized == null) {
    return undefined;
  }

  return map.get(normalized);
};

/**
 * Extracts the inserted row identifier across the various shapes returned by different
 * clients/drivers (numbers, objects, arrays). Falls back to `null` if nothing usable.
 */
const resolveInsertedId = (insertResult: any): number | null => {
  if (insertResult == null) {
    return null;
  }

  if (typeof insertResult === 'number') {
    return insertResult;
  }

  if (Array.isArray(insertResult)) {
    if (insertResult.length === 0) {
      return null;
    }

    const first = insertResult[0];
    if (first == null) {
      return null;
    }

    if (typeof first === 'number') {
      return first;
    }

    if (typeof first === 'object') {
      if ('id' in first) {
        return Number(first.id);
      }

      const idKey = Object.keys(first).find((key) => key.toLowerCase() === 'id');
      if (idKey) {
        return Number((first as Record<string, any>)[idKey]);
      }
    }
  }

  if (typeof insertResult === 'object' && 'id' in insertResult) {
    return Number(insertResult.id);
  }

  return null;
};

/**
 * Detects vendor-specific duplicate key errors so we can safely ignore them when our
 * goal is to insert-or-ignore without branching on the client everywhere.
 */
const isDuplicateEntryError = (error: any): boolean => {
  if (!error) {
    return false;
  }

  if (DUPLICATE_ERROR_CODES.has(error.code)) {
    return true;
  }

  const message = typeof error.message === 'string' ? error.message : '';
  return message.includes('duplicate key') || message.includes('UNIQUE constraint failed');
};

/**
 * Inserts a row while tolerating duplicates across all supported clients. Used when
 * bulk operations fall back to single inserts to resolve constraint conflicts.
 */
const insertRowWithDuplicateHandling = async (
  trx: Transaction,
  tableName: string,
  row: Record<string, any>,
  context: Record<string, any> = {}
) => {
  try {
    // `insert ignore` on mysql, `on conflict do nothing` on postgres and sqlite
    await trx.execute(insertStatement(strapi.db, tableName, [row], { ignoreDuplicates: true }));
  } catch (error: any) {
    if (!isDuplicateEntryError(error)) {
      const details = JSON.stringify(context);
      const wrapped = new Error(
        `Failed to insert row into ${tableName}: ${error.message} | context=${details}`
      );
      (wrapped as any).cause = error;
      throw wrapped;
    }
  }
};

/**
 * Normalizes identifiers into a comparable string so we can dedupe target ids
 * regardless of whether they come in as numbers, strings, or objects.
 */
const toComparisonKey = (value: any): string => {
  if (value === null || value === undefined) {
    return 'null';
  }

  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  return String(value);
};

/**
 * Formats ids for log output while keeping the log lightweight and JSON-safe.
 */
const toDisplayValue = (value: any): string => {
  if (value === null || value === undefined) {
    return 'null';
  }

  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

/**
 * Tracks how many relation rows we skipped because their targets are missing, so we
 * can emit a consolidated warning once the migration finishes copying relations.
 */
function recordSkippedRelations(context: SkippedRelationContext, skippedIds: any[]) {
  if (!skippedIds.length) {
    return;
  }

  const key = `${context.sourceUid}::${context.attributeName}::${context.joinTable ?? 'NO_JOIN_TABLE'}`;
  let stats = skippedRelationStats.get(key);

  if (!stats) {
    stats = {
      ...context,
      count: 0,
      samples: new Set<string>(),
    };
  }

  stats.count += skippedIds.length;

  for (const id of skippedIds) {
    if (stats.samples.size >= SKIPPED_RELATION_SAMPLE_LIMIT) {
      break;
    }

    stats.samples.add(toDisplayValue(id));
  }

  skippedRelationStats.set(key, stats);
}

/**
 * Emits aggregated warnings for all skipped relations and resets the counters.
 * This keeps the log readable even when millions of orphaned rows exist.
 */
function flushSkippedRelationLogs() {
  if (skippedRelationStats.size === 0) {
    return;
  }

  for (const stats of skippedRelationStats.values()) {
    const sampleArray = Array.from(stats.samples);
    const sampleText = sampleArray.length > 0 ? sampleArray.join(', ') : 'n/a';
    const targetInfo = stats.targetUid ? `target=${stats.targetUid}` : 'target=unknown';
    const joinTableInfo = stats.joinTable ? `joinTable=${stats.joinTable}` : 'joinTable=n/a';
    const ellipsis = stats.count > sampleArray.length ? ', ...' : '';

    strapi.log.warn(
      `[discard-drafts] Skipped ${stats.count} relation(s) for ${stats.sourceUid}.${stats.attributeName} (${targetInfo}, ${joinTableInfo}). Example target ids: ${sampleText}${ellipsis}`
    );
  }

  strapi.log.warn(
    '[discard-drafts] Some join-table relations referenced missing targets and were skipped. Review these warnings and clean up orphaned relations before rerunning the migration if needed.'
  );

  skippedRelationStats.clear();
}

/**
 * Returns every schema (content type or component) that can embed the provided component.
 * Cached because we consult it repeatedly while remapping nested components.
 */
function listComponentParentSchemas(componentUid: string): ParentSchemaInfo[] {
  if (!componentParentSchemasCache.has(componentUid)) {
    const schemas = [
      ...Object.values(strapi.contentTypes),
      ...Object.values(strapi.components),
    ] as any[];

    const parents = schemas
      .filter((schema) => {
        if (!schema?.attributes) {
          return false;
        }

        return Object.values(schema.attributes).some((attr: any) => {
          if (attr.type === 'component') {
            return attr.component === componentUid;
          }

          if (attr.type === 'dynamiczone') {
            return attr.components?.includes(componentUid);
          }

          return false;
        });
      })
      .map((schema) => ({ uid: schema.uid, collectionName: schema.collectionName }));

    componentParentSchemasCache.set(componentUid, parents);
  }

  return componentParentSchemasCache.get(componentUid)!;
}

/**
 * Memoized helper for checking whether a table exists. Avoids repeating expensive
 * information_schema queries when we touch the same join table many times.
 */
async function ensureTableExists(trx: Transaction, tableName: string): Promise<boolean> {
  if (!joinTableExistsCache.has(tableName)) {
    const exists = await strapi.db.hasTable(tableName, trx);
    joinTableExistsCache.set(tableName, exists);
  }

  return joinTableExistsCache.get(tableName)!;
}

type FilterRelationsWithExistingTargetsParams<T> = {
  trx: Transaction;
  targetUid?: string;
  relations: T[];
  getTargetId: (relation: T) => any;
};

/**
 * Filters out relation rows whose target entity no longer exists, returning the safe
 * rows along with a list of skipped ids so we can log them later.
 */
async function filterRelationsWithExistingTargets<T>({
  trx,
  targetUid,
  relations,
  getTargetId,
}: FilterRelationsWithExistingTargetsParams<T>): Promise<{ relations: T[]; skippedIds: any[] }> {
  if (!relations.length) {
    return { relations, skippedIds: [] };
  }

  if (!targetUid) {
    return { relations, skippedIds: [] };
  }

  const targetMeta = strapi.db.metadata.get(targetUid);
  if (!targetMeta) {
    return { relations, skippedIds: [] };
  }

  const tableName = targetMeta.tableName;
  const primaryKeyColumn = resolvePrimaryKeyColumn(targetMeta);

  if (!tableName) {
    return { relations, skippedIds: [] };
  }

  const uniqueIdMap = new Map<string, any>();

  for (const relation of relations) {
    const targetId = getTargetId(relation);

    if (targetId == null) {
      continue;
    }

    const key = toComparisonKey(targetId);
    if (!uniqueIdMap.has(key)) {
      uniqueIdMap.set(key, targetId);
    }
  }

  if (uniqueIdMap.size === 0) {
    return { relations, skippedIds: [] };
  }

  const hasTable = await ensureTableExists(trx, tableName);
  if (!hasTable) {
    return { relations: [], skippedIds: Array.from(uniqueIdMap.values()) };
  }

  const existingKeys = new Set<string>();
  const uniqueIds = Array.from(uniqueIdMap.values());
  const idChunks = chunkArray(uniqueIds, getBatchSize(trx, 1000));

  for (const chunk of idChunks) {
    const rows = await selectRows(
      trx,
      sql`select ${column(primaryKeyColumn)} from ${table(tableName)} where ${isIn(
        primaryKeyColumn,
        chunk
      )}`
    );
    for (const row of rows) {
      const value = row[primaryKeyColumn];
      existingKeys.add(toComparisonKey(value));
    }
  }

  const filteredRelations: T[] = [];
  const skippedIds: any[] = [];

  for (const relation of relations) {
    const targetId = getTargetId(relation);

    if (targetId == null) {
      skippedIds.push(targetId);
      continue;
    }

    if (existingKeys.has(toComparisonKey(targetId))) {
      filteredRelations.push(relation);
    } else {
      skippedIds.push(targetId);
    }
  }

  return { relations: filteredRelations, skippedIds };
}

type ComponentHierarchyCaches = {
  parentInstanceCache: Map<string, ComponentParentInstance | null>;
  ancestorDpCache: Map<string, boolean>;
  parentDpCache: Map<string, boolean>;
};

const getParentInstanceCacheKey = (
  componentUid: string,
  componentId: number | string,
  excludeUid: string | undefined
) => `${componentUid}:${componentId}:${excludeUid ?? 'ALL'}`;

/**
 * Resolves the owning parent of every component instance in `componentRelations` up front, with
 * one query per (potential parent join table, component type, id chunk) instead of one query per
 * instance per potential parent table, and stores the answers in `caches.parentInstanceCache`.
 *
 * `findComponentParentInstance` then answers from the cache. The lookup order is unchanged: parent
 * schemas are tried in `listComponentParentSchemas` order and the first table holding the instance
 * wins. Instances found in no table are cached as `null`, exactly as the per-instance lookup would.
 * If an instance has several rows in the same join table, the row with the lowest id wins; the
 * per-instance lookup took whichever row the database returned first.
 */
async function prefetchComponentParentInstances(
  trx: Transaction,
  identifiers: any,
  componentRelations: Array<Record<string, any>>,
  excludeUid: string | undefined,
  caches: ComponentHierarchyCaches
): Promise<void> {
  const componentIdColumn = getComponentJoinColumnInverseName(identifiers);
  const componentTypeColumn = getComponentTypeColumn(identifiers);
  const entityIdColumn = getComponentJoinColumnEntityName(identifiers);

  // keyed by the stringified id (as in the cache key), keeping the raw value for the query
  const idsByComponentUid = new Map<string, Map<string, string | number>>();
  for (const relation of componentRelations) {
    const componentSchema = strapi.components[
      relation[componentTypeColumn] as keyof typeof strapi.components
    ] as any;
    const componentId = relation[componentIdColumn];
    if (!componentSchema || componentId == null) {
      continue;
    }

    const ids = idsByComponentUid.get(componentSchema.uid) ?? new Map<string, string | number>();
    ids.set(String(componentId), componentId);
    idsByComponentUid.set(componentSchema.uid, ids);
  }

  for (const [componentUid, ids] of idsByComponentUid) {
    let unresolved = Array.from(ids.keys()).filter(
      (id) =>
        !caches.parentInstanceCache.has(getParentInstanceCacheKey(componentUid, id, excludeUid))
    );

    const potentialParents = listComponentParentSchemas(componentUid).filter(
      (schema) => schema.uid !== excludeUid
    );

    for (const parentSchema of potentialParents) {
      if (unresolved.length === 0) {
        break;
      }

      if (!parentSchema.collectionName) {
        continue;
      }

      const parentJoinTableName = getComponentJoinTableName(
        parentSchema.collectionName,
        identifiers
      );

      try {
        if (!(await ensureTableExists(trx, parentJoinTableName))) {
          continue;
        }
      } catch {
        continue;
      }

      const found = new Set<string>();
      for (const idChunk of chunkArray(unresolved, getBatchSize(trx, 1000))) {
        let rows: Array<Record<string, any>>;
        try {
          rows = await selectRows(
            trx,
            sql`select ${columnList([componentIdColumn, entityIdColumn])} from ${table(
              parentJoinTableName
            )} where ${and(
              equals({ [componentTypeColumn]: componentUid }),
              isIn(
                componentIdColumn,
                idChunk.map((id) => ids.get(id)!)
              )
            )} order by ${column('id')}`
          );
        } catch {
          // as with a failed per-instance lookup, these instances move on to the next table
          continue;
        }

        for (const row of rows) {
          const componentId = String(row[componentIdColumn]);
          if (found.has(componentId)) {
            continue;
          }

          found.add(componentId);
          caches.parentInstanceCache.set(
            getParentInstanceCacheKey(componentUid, componentId, excludeUid),
            { uid: parentSchema.uid, parentId: row[entityIdColumn] }
          );
        }
      }

      if (found.size > 0) {
        unresolved = unresolved.filter((id) => !found.has(id));
      }
    }

    for (const componentId of unresolved) {
      caches.parentInstanceCache.set(
        getParentInstanceCacheKey(componentUid, componentId, excludeUid),
        null
      );
    }
  }
}

/**
 * Locates the owning entity (content type or component) for a given component instance.
 * This mirrors the document service logic we need in order to decide whether a relation
 * should propagate to drafts, and is cached for performance.
 */
async function findComponentParentInstance(
  trx: Transaction,
  identifiers: any,
  componentUid: string,
  componentId: number | string,
  excludeUid: string | undefined,
  caches: ComponentHierarchyCaches
): Promise<ComponentParentInstance | null> {
  const cacheKey = getParentInstanceCacheKey(componentUid, componentId, excludeUid);
  if (caches.parentInstanceCache.has(cacheKey)) {
    return caches.parentInstanceCache.get(cacheKey)!;
  }

  const parentComponentIdColumn = getComponentJoinColumnInverseName(identifiers);
  const parentComponentTypeColumn = getComponentTypeColumn(identifiers);
  const parentEntityIdColumn = getComponentJoinColumnEntityName(identifiers);

  const potentialParents = listComponentParentSchemas(componentUid).filter(
    (schema) => schema.uid !== excludeUid
  );

  for (const parentSchema of potentialParents) {
    if (!parentSchema.collectionName) {
      continue;
    }

    const parentJoinTableName = getComponentJoinTableName(parentSchema.collectionName, identifiers);

    try {
      if (!(await ensureTableExists(trx, parentJoinTableName))) {
        continue;
      }

      const [parentRow] = await selectRows(
        trx,
        sql`select ${column(parentEntityIdColumn)} from ${table(parentJoinTableName)} where ${equals(
          {
            [parentComponentIdColumn]: componentId,
            [parentComponentTypeColumn]: componentUid,
          }
        )} limit 1`
      );

      if (parentRow) {
        const parentInstance: ComponentParentInstance = {
          uid: parentSchema.uid,
          parentId: parentRow[parentEntityIdColumn],
        };

        caches.parentInstanceCache.set(cacheKey, parentInstance);
        return parentInstance;
      }
    } catch {
      continue;
    }
  }

  caches.parentInstanceCache.set(cacheKey, null);
  return null;
}

/**
 * Fetches and caches database metadata for a component uid. Saves repeated lookups while
 * cloning the same component type thousands of times.
 */
const getComponentMeta = (componentUid: string) => {
  if (!componentMetaCache.has(componentUid)) {
    const meta = getComponentMetadataByUid(componentUid);
    componentMetaCache.set(componentUid, meta ?? null);
  }

  return componentMetaCache.get(componentUid);
};

/**
 * Determines whether a component's parent entity participates in draft/publish,
 * short-circuiting a lot of recursion when deciding relation propagation rules.
 */
async function hasDraftPublishAncestorForParent(
  trx: Transaction,
  identifiers: any,
  parent: ComponentParentInstance,
  caches: ComponentHierarchyCaches
): Promise<boolean> {
  const cacheKey = `${parent.uid}:${parent.parentId}`;
  if (caches.parentDpCache.has(cacheKey)) {
    return caches.parentDpCache.get(cacheKey)!;
  }

  const parentContentType = strapi.contentTypes[
    parent.uid as keyof typeof strapi.contentTypes
  ] as any;
  if (parentContentType) {
    const result = !!parentContentType?.options?.draftAndPublish;
    caches.parentDpCache.set(cacheKey, result);
    return result;
  }

  const parentComponent = strapi.components[parent.uid as keyof typeof strapi.components] as any;
  if (!parentComponent) {
    caches.parentDpCache.set(cacheKey, false);
    return false;
  }

  const result = await hasDraftPublishAncestorForComponent(
    trx,
    identifiers,
    parent.uid,
    parent.parentId,
    undefined,
    caches
  );
  caches.parentDpCache.set(cacheKey, result);
  return result;
}

/**
 * Recursively checks whether a component lies beneath a draft/publish-enabled parent
 * component or content type. We mirror discardDraft's propagation guard.
 */
async function hasDraftPublishAncestorForComponent(
  trx: Transaction,
  identifiers: any,
  componentUid: string,
  componentId: number | string,
  excludeUid: string | undefined,
  caches: ComponentHierarchyCaches
): Promise<boolean> {
  const cacheKey = `${componentUid}:${componentId}:${excludeUid ?? 'ALL'}`;
  if (caches.ancestorDpCache.has(cacheKey)) {
    return caches.ancestorDpCache.get(cacheKey)!;
  }

  const parent = await findComponentParentInstance(
    trx,
    identifiers,
    componentUid,
    componentId,
    excludeUid,
    caches
  );

  if (!parent) {
    caches.ancestorDpCache.set(cacheKey, false);
    return false;
  }

  const result = await hasDraftPublishAncestorForParent(trx, identifiers, parent, caches);
  caches.ancestorDpCache.set(cacheKey, result);
  return result;
}

/**
 * Abstracts `NOW()` handling so that timestamps stay consistent across databases: the
 * database's `CURRENT_TIMESTAMP`, as knex's `fn.now()` rendered it.
 */
const resolveNowValue = (): SQL => sql`CURRENT_TIMESTAMP`;

/**
 * Builds or retrieves the published→draft id map for a target content type, caching
 * the result so nested relation remapping can reuse the work.
 */
async function getDraftMapForTarget(
  trx: Transaction,
  targetUid: string,
  draftMapCache: Map<string, Map<number, number> | null>
): Promise<Map<number, number> | null> {
  if (draftMapCache.has(targetUid)) {
    return draftMapCache.get(targetUid) ?? null;
  }

  const targetMeta = strapi.db.metadata.get(targetUid);
  if (!targetMeta) {
    draftMapCache.set(targetUid, null);
    return null;
  }

  const map = await buildPublishedToDraftMap({
    trx,
    uid: targetUid,
    meta: targetMeta,
    options: { requireDraftAndPublish: true },
  });

  draftMapCache.set(targetUid, map ?? null);
  return map ?? null;
}

/**
 * Builds a reverse map from draft IDs to published IDs for a target content type.
 * This is needed to check if a target ID is already a draft and find its published version.
 */
async function getDraftToPublishedMap(
  trx: Transaction,
  targetUid: string,
  reverseMapCache: Map<string, Map<number, number> | null>,
  draftMapCache?: Map<string, Map<number, number> | null>
): Promise<Map<number, number> | null> {
  if (reverseMapCache.has(targetUid)) {
    return reverseMapCache.get(targetUid) ?? null;
  }

  const targetMeta = strapi.db.metadata.get(targetUid);
  if (!targetMeta) {
    reverseMapCache.set(targetUid, null);
    return null;
  }

  const draftToPublishedMap = new Map<number, number>();
  const draftMap = await getDraftMapForTarget(trx, targetUid, draftMapCache ?? new Map());
  if (draftMap) {
    // Reverse the published->draft map to get draft->published
    for (const [publishedId, draftId] of draftMap.entries()) {
      draftToPublishedMap.set(draftId, publishedId);
    }
    debug(
      `[getDraftToPublishedMap] ${targetUid}: Built reverse map with ${draftToPublishedMap.size} entries (draft->published)`
    );
  } else {
    debug(`[getDraftToPublishedMap] ${targetUid}: No draft map found, returning null`);
  }

  reverseMapCache.set(targetUid, draftToPublishedMap.size > 0 ? draftToPublishedMap : null);
  return draftToPublishedMap.size > 0 ? draftToPublishedMap : null;
}

/**
 * Checks if a target ID is published or draft by querying the database.
 */
async function getTargetPublicationState(
  trx: Transaction,
  targetId: number | string,
  targetUid: string
): Promise<'published' | 'draft' | null> {
  const targetMeta = strapi.db.metadata.get(targetUid);
  if (!targetMeta) {
    return null;
  }

  const [target] = await selectRows(
    trx,
    sql`select ${column('published_at')} from ${table(targetMeta.tableName)} where ${equals({
      id: targetId,
    })} limit 1`
  );

  if (!target) {
    return null;
  }

  return target.published_at !== null ? 'published' : 'draft';
}

/**
 * Maps relation foreign keys so that draft entities reference draft targets when those
 * targets exist; otherwise we preserve the original reference (matching discardDraft).
 *
 * When mapping for a draft component: maps published targets → draft targets
 * When mapping for a published component: maps draft targets → published targets (if needed)
 */
async function mapTargetId(
  trx: Transaction,
  originalId: number | string | null,
  targetUid: string | undefined,
  parentUid: string,
  parentPublishedToDraftMap: Map<number, number>,
  draftMapCache: Map<string, Map<number, number> | null>,
  isForDraftEntity: boolean = true,
  reverseMapCache?: Map<string, Map<number, number> | null>
) {
  if (originalId == null || !targetUid) {
    return originalId;
  }

  if (targetUid === parentUid) {
    if (isForDraftEntity) {
      return parentPublishedToDraftMap.get(Number(originalId)) ?? originalId;
    }
    // For published entity, if we got a draft ID, find the published version
    const effectiveReverseCache = reverseMapCache ?? new Map();
    const reverseMap = await getDraftToPublishedMap(
      trx,
      targetUid,
      effectiveReverseCache,
      draftMapCache
    );
    if (reverseMap) {
      return reverseMap.get(Number(originalId)) ?? originalId;
    }
    return originalId;
  }

  const targetMap = await getDraftMapForTarget(trx, targetUid, draftMapCache);
  if (!targetMap) {
    return originalId;
  }

  // Check if the original ID is already a draft or published
  const targetState = await getTargetPublicationState(trx, Number(originalId), targetUid);

  if (isForDraftEntity) {
    // For draft entities: map published targets to draft targets
    if (targetState === 'published') {
      return targetMap.get(Number(originalId)) ?? originalId;
    }
    if (targetState === 'draft') {
      // Already a draft, keep it
      return originalId;
    }
    // If we can't determine state, try the map lookup
    return targetMap.get(Number(originalId)) ?? originalId;
  }
  // For published entities: map draft targets to published targets
  if (targetState === 'draft') {
    const effectiveReverseCache = reverseMapCache ?? new Map();
    const reverseMap = await getDraftToPublishedMap(
      trx,
      targetUid,
      effectiveReverseCache,
      draftMapCache
    );
    if (reverseMap) {
      return reverseMap.get(Number(originalId)) ?? originalId;
    }
    return originalId;
  }
  if (targetState === 'published') {
    // Already published, keep it
    return originalId;
  }
  // If we can't determine state, assume it's published
  return originalId;
}

/**
 * Clones a database row and strips the `id` column so it can be reinserted as a new row.
 */
const ensureObjectWithoutId = (row: Record<string, any>) => {
  const cloned = { ...row };
  if ('id' in cloned) {
    delete cloned.id;
  }
  return cloned;
};

/**
 * Duplicates join-table relations for a component instance while remapping any foreign
 * keys to draft targets. Mirrors the runtime clone logic but operates entirely in SQL.
 */
async function cloneComponentRelationJoinTables(
  trx: Transaction,
  componentMeta: any,
  componentUid: string,
  originalComponentId: number,
  newComponentId: number,
  parentUid: string,
  parentPublishedToDraftMap: Map<number, number>,
  draftMapCache: Map<string, Map<number, number> | null>,
  isForDraftEntity: boolean = true,
  reverseMapCache?: Map<string, Map<number, number> | null>
) {
  for (const [attributeName, attribute] of Object.entries(componentMeta.attributes) as Array<
    [string, any]
  >) {
    if (attribute.type !== 'relation' || !attribute.joinTable) {
      continue;
    }

    const rawComponentAttribute = (
      strapi.components[componentUid as keyof typeof strapi.components] as any
    )?.attributes?.[attributeName];

    // Component and dynamic zone links need deep cloning of target component rows.
    // Skip the generic join-table copier so the recursive clone path can handle them.
    if (
      rawComponentAttribute?.type === 'component' ||
      rawComponentAttribute?.type === 'dynamiczone'
    ) {
      continue;
    }

    const joinTable = attribute.joinTable;
    const sourceColumnName = joinTable.joinColumn.name;
    // Morph join tables use morphColumn instead of inverseJoinColumn — skip them
    if (!joinTable.inverseJoinColumn) {
      continue;
    }
    const targetColumnName = joinTable.inverseJoinColumn.name;

    if (!componentMeta.relationsLogPrinted) {
      debug(
        `[cloneComponentRelationJoinTables] Inspecting join table ${joinTable.name} for component ${componentUid}`
      );
      componentMeta.relationsLogPrinted = true;
    }

    const relations = await selectAll(
      trx,
      joinTable.name,
      equals({ [sourceColumnName]: originalComponentId })
    );

    if (relations.length === 0) {
      continue;
    }

    const preparedRelations: Array<Record<string, any>> = [];

    for (const relation of relations) {
      const clonedRelation = ensureObjectWithoutId(relation);
      clonedRelation[sourceColumnName] = newComponentId;

      if (targetColumnName in clonedRelation) {
        const originalTargetId = clonedRelation[targetColumnName];
        clonedRelation[targetColumnName] = await mapTargetId(
          trx,
          clonedRelation[targetColumnName],
          attribute.target,
          parentUid,
          parentPublishedToDraftMap,
          draftMapCache,
          isForDraftEntity,
          reverseMapCache
        );

        debug(
          `[cloneComponentRelationJoinTables] ${componentUid} join ${joinTable.name}: mapped ${targetColumnName} from ${originalTargetId} to ${clonedRelation[targetColumnName]} (target=${attribute.target})`
        );
      }

      preparedRelations.push(clonedRelation);
    }

    let relationsToInsert = preparedRelations;

    if (preparedRelations.some((relation) => targetColumnName in relation)) {
      const { relations: safeRelations, skippedIds } = await filterRelationsWithExistingTargets({
        trx,
        targetUid: attribute.target,
        relations: preparedRelations,
        getTargetId: (relation) => relation[targetColumnName],
      });

      recordSkippedRelations(
        {
          sourceUid: componentUid,
          attributeName,
          targetUid: attribute.target,
          joinTable: joinTable.name,
        },
        skippedIds
      );

      relationsToInsert = safeRelations;
    }

    if (relationsToInsert.length === 0) {
      continue;
    }

    for (const relation of relationsToInsert) {
      // Ensure we're only creating relations for the NEW component, not the original
      // The sourceColumnName must be newComponentId to ensure we don't accidentally modify
      // the original published component's relations
      if (relation[sourceColumnName] !== newComponentId) {
        debug(
          `[cloneComponentRelationJoinTables] ERROR: Relation source ${relation[sourceColumnName]} does not match newComponentId ${newComponentId} - skipping to prevent modifying original component relations`
        );
        continue;
      }

      debug(
        `[cloneComponentRelationJoinTables] inserting relation into ${joinTable.name} (component=${componentUid}, source=${relation[sourceColumnName]}, target=${relation[targetColumnName]})`
      );

      await insertRowWithDuplicateHandling(trx, joinTable.name, relation, {
        componentUid,
        originalComponentId,
        newComponentId,
        joinTable: joinTable.name,
        sourceColumnName,
        targetColumnName,
        targetUid: attribute.target,
        parentUid,
      });
    }
  }
}

/**
 * Clones a component row (including nested relations) so the newly created draft entity
 * owns its own copy, matching what the document service would have produced.
 */
async function cloneComponentInstance({
  trx,
  componentUid,
  componentId,
  parentUid,
  parentPublishedToDraftMap,
  draftMapCache,
  clonedComponentPairsCache,
  isForDraftEntity = true,
  reverseMapCache,
}: {
  trx: Transaction;
  componentUid: string;
  componentId: number;
  parentUid: string;
  parentPublishedToDraftMap: Map<number, number>;
  draftMapCache: Map<string, Map<number, number> | null>;
  clonedComponentPairsCache?: ClonedComponentPairsCache;
  isForDraftEntity?: boolean;
  reverseMapCache?: Map<string, Map<number, number> | null>;
}): Promise<number> {
  const componentMeta = getComponentMeta(componentUid);
  if (!componentMeta) {
    return componentId;
  }

  const componentTableName = componentMeta.tableName;
  const componentPrimaryKey = Number.isNaN(Number(componentId)) ? componentId : Number(componentId);
  const [componentRow] = await selectRows(
    trx,
    sql`select * from ${table(componentTableName)} where ${equals({
      id: componentPrimaryKey,
    })} limit 1`
  );

  if (!componentRow) {
    return componentId;
  }

  const newComponentRow: Record<string, any> = ensureObjectWithoutId(componentRow);

  // `document_id`, `created_at`, `updated_at` are Strapi system columns whose names remain stable across the
  // identifier-shortening migration, so it’s safe to check them directly here.
  if ('document_id' in newComponentRow) {
    newComponentRow.document_id = createId();
  }

  if ('updated_at' in newComponentRow) {
    newComponentRow.updated_at = resolveNowValue();
  }

  if ('created_at' in newComponentRow && newComponentRow.created_at == null) {
    newComponentRow.created_at = resolveNowValue();
  }

  for (const attribute of Object.values(componentMeta.attributes) as any) {
    if (!isPersistedJoinColumnRelation(attribute)) {
      continue;
    }

    const joinColumn = attribute.joinColumn;
    if (!joinColumn) {
      continue;
    }

    const columnName = joinColumn.name;
    if (!columnName || !(columnName in newComponentRow)) {
      continue;
    }

    newComponentRow[columnName] = await mapTargetId(
      trx,
      newComponentRow[columnName],
      attribute.target,
      parentUid,
      parentPublishedToDraftMap,
      draftMapCache,
      isForDraftEntity,
      reverseMapCache
    );
  }

  // mysql2 deserializes JSON columns on SELECT but does not re-serialize
  // them on INSERT. Ensure any object values in JSON/blocks columns are stringified.
  serializeJsonColumns(newComponentRow, componentMeta);

  const insertComponent = insertStatement(strapi.db, componentTableName, [newComponentRow]);

  let insertResult;
  if (supportsReturning()) {
    try {
      insertResult = (await trx.execute(sql`${insertComponent} returning ${column('id')}`)).rows;
    } catch {
      insertResult = (await trx.execute(insertComponent)).insertId;
    }
  } else {
    // the auto-increment id of the row (mysql, sqlite)
    insertResult = (await trx.execute(insertComponent)).insertId;
  }

  let newComponentId = resolveInsertedId(insertResult);

  if (!newComponentId) {
    if ('document_id' in newComponentRow && newComponentRow.document_id) {
      const [insertedRow] = await selectRows(
        trx,
        sql`select ${column('id')} from ${table(componentTableName)} where ${equals({
          document_id: newComponentRow.document_id,
        })} order by ${column('id')} desc limit 1`
      );
      newComponentId = insertedRow?.id ?? null;
    }

    if (!newComponentId) {
      const [insertedRow] = await selectRows(
        trx,
        sql`select ${column('id')} from ${table(componentTableName)} order by ${column(
          'id'
        )} desc limit 1`
      );
      newComponentId = insertedRow?.id ?? null;
    }
  }

  if (!newComponentId) {
    throw new Error(`Failed to clone component ${componentUid} (id: ${componentId})`);
  }

  newComponentId = Number(newComponentId);

  if (Number.isNaN(newComponentId)) {
    throw new Error(`Invalid cloned component identifier for ${componentUid} (id: ${componentId})`);
  }

  recordClonedComponentPair(
    clonedComponentPairsCache,
    componentUid,
    Number(componentPrimaryKey),
    newComponentId
  );

  await cloneComponentRelationJoinTables(
    trx,
    componentMeta,
    componentUid,
    Number(componentPrimaryKey),
    newComponentId,
    parentUid,
    parentPublishedToDraftMap,
    draftMapCache,
    isForDraftEntity,
    reverseMapCache
  );

  // Clone nested components (component and dynamiczone attributes) so draft has its own copy
  const componentSchema = strapi.components[componentUid as keyof typeof strapi.components] as any;
  const collectionName = componentSchema?.collectionName;
  if (collectionName && componentSchema?.attributes) {
    const identifiers = strapi.db.metadata.identifiers;
    const entityIdCol = getComponentJoinColumnEntityName(identifiers);
    const componentIdCol = getComponentJoinColumnInverseName(identifiers);
    const componentTypeCol = getComponentTypeColumn(identifiers);
    const fieldCol = identifiers.FIELD_COLUMN;

    // Use the raw component schema here: DB metadata transforms component/DZ attrs into relations,
    // so their original `type` values are only available on the schema definition.
    for (const [attrName, attr] of Object.entries(componentSchema.attributes || {}) as Array<
      [string, any]
    >) {
      if (attr.type === 'component') {
        const nestedJoinTableName = getComponentJoinTableName(collectionName, identifiers);
        if (!(await ensureTableExists(trx, nestedJoinTableName))) continue;
        const nestedRows = await selectAll(
          trx,
          nestedJoinTableName,
          equals({
            [entityIdCol]: componentPrimaryKey,
            [componentTypeCol]: attr.component,
            [fieldCol]: attrName,
          })
        );
        for (const row of nestedRows) {
          const nestedId = Number(row[componentIdCol]);
          if (Number.isNaN(nestedId)) continue;
          const newNestedId = await cloneComponentInstance({
            trx,
            componentUid: attr.component,
            componentId: nestedId,
            parentUid: componentUid,
            parentPublishedToDraftMap,
            draftMapCache,
            clonedComponentPairsCache,
            isForDraftEntity,
            reverseMapCache,
          });
          const { id: _id, ...rest } = row;
          await insertRowWithDuplicateHandling(trx, nestedJoinTableName, {
            ...rest,
            [entityIdCol]: newComponentId,
            [componentIdCol]: newNestedId,
          });
        }
      } else if (attr.type === 'dynamiczone' && Array.isArray(attr.components)) {
        const dzJoinTableName = getDzJoinTableName(collectionName, identifiers);
        if (!(await ensureTableExists(trx, dzJoinTableName))) continue;
        const dzRows = await selectAll(
          trx,
          dzJoinTableName,
          equals({ [entityIdCol]: componentPrimaryKey, [fieldCol]: attrName })
        );
        for (const row of dzRows) {
          const nestedType = row[componentTypeCol];
          const nestedId = Number(row[componentIdCol]);
          if (!nestedType || Number.isNaN(nestedId)) continue;
          const newNestedId = await cloneComponentInstance({
            trx,
            componentUid: nestedType,
            componentId: nestedId,
            parentUid: componentUid,
            parentPublishedToDraftMap,
            draftMapCache,
            clonedComponentPairsCache,
            isForDraftEntity,
            reverseMapCache,
          });
          const { id: _id, ...rest } = row;
          await insertRowWithDuplicateHandling(trx, dzJoinTableName, {
            ...rest,
            [entityIdCol]: newComponentId,
            [componentIdCol]: newNestedId,
          });
        }
      }
    }
  }

  return newComponentId;
}

type DraftMapOptions = {
  requireDraftAndPublish?: boolean;
};

/**
 * Generates a map between published row ids and their corresponding draft ids so we can
 * rewire relations in bulk. Handles localization nuances and caches the newest draft.
 */
async function buildPublishedToDraftMap({
  trx,
  uid,
  meta,
  options = {},
}: {
  trx: Transaction;
  uid: string;
  meta: any;
  options?: DraftMapOptions;
}): Promise<Map<number, number> | null> {
  if (!meta) {
    return null;
  }

  const model = strapi.getModel(uid as UID.ContentType);
  const hasDraftAndPublishEnabled = contentTypes.hasDraftAndPublish(model);

  if (options.requireDraftAndPublish && !hasDraftAndPublishEnabled) {
    return null;
  }

  // `document_id`, `locale`, and `published_at` are core columns that keep their exact names after the
  // identifier-shortening migration, so selecting them by literal is safe.
  const selectEntries = sql`select ${columnList(['id', 'document_id', 'locale'])} from ${table(
    meta.tableName
  )}`;
  // One transaction is one connection: run the two selects one after the other
  const publishedEntries = await selectRows(
    trx,
    sql`${selectEntries} where ${column('published_at')} is not null`
  );
  const draftEntries = await selectRows(
    trx,
    sql`${selectEntries} where ${column('published_at')} is null`
  );

  if (publishedEntries.length === 0 || draftEntries.length === 0) {
    return null;
  }

  const contentType = strapi.contentTypes[uid as keyof typeof strapi.contentTypes] as any;
  const isLocalized = strapi.localization.isLocalizedContentType(contentType);

  const draftByDocumentId = new Map<string, (typeof draftEntries)[0]>();
  for (const draft of draftEntries) {
    if (!draft.document_id) {
      continue;
    }

    const key = isLocalized ? `${draft.document_id}:${draft.locale || ''}` : draft.document_id;
    const existing = draftByDocumentId.get(key);
    if (!existing) {
      draftByDocumentId.set(key, draft);
      continue;
    }

    const existingId = Number(existing.id);
    const draftId = Number(draft.id);

    if (Number.isNaN(existingId) || Number.isNaN(draftId)) {
      draftByDocumentId.set(key, draft);
      continue;
    }

    if (draftId > existingId) {
      draftByDocumentId.set(key, draft);
    }
  }

  const publishedToDraftMap = new Map<number, number>();
  for (const published of publishedEntries) {
    if (!published.document_id) {
      continue;
    }

    const key = isLocalized
      ? `${published.document_id}:${published.locale || ''}`
      : published.document_id;

    const draft = draftByDocumentId.get(key);
    if (draft) {
      const publishedId = normalizeId(published.id);
      const draftId = normalizeId(draft.id);

      if (publishedId == null || draftId == null) {
        continue;
      }

      publishedToDraftMap.set(publishedId, draftId);
    }
  }

  return publishedToDraftMap.size > 0 ? publishedToDraftMap : null;
}

/**
 * Copy relations within the same content type (self-referential relations)
 */
async function copyRelationsForContentType({
  trx,
  uid,
  publishedToDraftMap,
}: {
  trx: Transaction;
  uid: string;
  publishedToDraftMap: Map<number, number>;
}) {
  const meta = strapi.db.metadata.get(uid);
  if (!meta) return;

  const publishedIds = Array.from(publishedToDraftMap.keys());

  for (const attribute of Object.values(meta.attributes) as any) {
    if (attribute.type !== 'relation' || attribute.target !== uid) {
      continue;
    }

    const joinTable = attribute.joinTable;
    if (!joinTable) {
      continue;
    }

    // Skip component join tables - they are handled by copyComponentRelations
    if (joinTable.name.includes('_cmps')) {
      continue;
    }

    const { name: sourceColumnName } = joinTable.joinColumn;
    // Morph join tables use morphColumn instead of inverseJoinColumn — skip them
    if (!joinTable.inverseJoinColumn) {
      continue;
    }
    const { name: targetColumnName } = joinTable.inverseJoinColumn;

    // Process in batches to avoid MySQL query size limits and SQLite expression tree limits
    const publishedIdsChunks = chunkArray(publishedIds, getBatchSize(trx, 1000));

    for (const publishedIdsChunk of publishedIdsChunks) {
      const draftSourceIds = publishedIdsChunk
        .map((value) => getMappedValue(publishedToDraftMap, value))
        .filter((value): value is number => value != null) as number[];

      // Get relations where the source is a published entry (in batches)
      const relations = await selectAll(
        trx,
        joinTable.name,
        isIn(sourceColumnName, publishedIdsChunk),
        getJoinTableOrderBy(joinTable, sourceColumnName)
      );

      if (relations.length === 0) {
        continue;
      }

      // Create new relations pointing to draft entries
      // Remove the 'id' field to avoid duplicate key errors
      const newRelations = relations
        .map((relation) => {
          const newSourceId = getMappedValue(publishedToDraftMap, relation[sourceColumnName]);
          const newTargetId = getMappedValue(publishedToDraftMap, relation[targetColumnName]);

          if (!newSourceId || !newTargetId) {
            // Skip if no mapping found
            return null;
          }

          // Create new relation object without the 'id' field
          const { id: _id, ...relationWithoutId } = relation;
          return {
            ...relationWithoutId,
            [sourceColumnName]: newSourceId,
            [targetColumnName]: newTargetId,
          };
        })
        .filter((relation): relation is Row => relation !== null);

      if (newRelations.length === 0) {
        continue;
      }

      const existingKeys = await getExistingRelationKeys({
        trx,
        joinTable,
        sourceColumnName,
        targetColumnName,
        filterIds: draftSourceIds,
      });

      const relationsToInsert = newRelations.filter((relation) => {
        const targetId = normalizeId(relation[targetColumnName]) ?? relation[targetColumnName];
        const key = buildRelationKey(relation, sourceColumnName, targetId);
        return !existingKeys.has(key);
      });

      if (relationsToInsert.length === 0) {
        continue;
      }

      await insertRelationsWithDuplicateHandling({
        trx,
        tableName: joinTable.name,
        relations: relationsToInsert,
        context: {
          reason: 'duplicate-self-relation-check',
          sourceUid: uid,
          targetUid: uid,
        },
      });
    }
  }
}

/**
 * Copy relations from other content types that target this content type
 */
async function copyRelationsFromOtherContentTypes({
  trx,
  uid,
  publishedToDraftMap,
}: {
  trx: Transaction;
  uid: string;
  publishedToDraftMap: Map<number, number>;
}) {
  const targetMeta = strapi.db.metadata.get(uid);
  if (!targetMeta) {
    return;
  }

  const publishedTargetIds = Array.from(publishedToDraftMap.keys())
    .map((value) => normalizeId(value))
    .filter((value): value is number => value != null);

  if (publishedTargetIds.length === 0) {
    return;
  }

  const draftTargetIds = Array.from(publishedToDraftMap.values())
    .map((value) => normalizeId(value))
    .filter((value): value is number => value != null);

  const models = [
    ...(Object.values(strapi.contentTypes) as any[]),
    ...(Object.values(strapi.components) as any[]),
  ];

  for (const model of models) {
    const dbModel = strapi.db.metadata.get(model.uid);
    if (!dbModel) {
      continue;
    }

    const sourceHasDraftAndPublish = Boolean(model.options?.draftAndPublish);

    for (const attribute of Object.values(dbModel.attributes) as any) {
      if (attribute.type !== 'relation' || attribute.target !== uid) {
        continue;
      }

      const joinTable = attribute.joinTable;
      if (!joinTable) {
        continue;
      }

      // Component join tables are handled separately when cloning components.
      if (joinTable.name.includes('_cmps')) {
        continue;
      }

      // If the source content type also has draft/publish, its own cloning routine will recreate its relations.
      if (sourceHasDraftAndPublish) {
        continue;
      }

      const { name: sourceColumnName } = joinTable.joinColumn;
      if (!joinTable.inverseJoinColumn) {
        continue;
      }
      const { name: targetColumnName } = joinTable.inverseJoinColumn;

      // Query existing relations by target IDs to avoid duplicates
      const existingKeys = await getExistingRelationKeys({
        trx,
        joinTable,
        sourceColumnName,
        targetColumnName,
        filterIds: draftTargetIds,
        filterColumnName: targetColumnName,
      });

      const publishedIdChunks = chunkArray(publishedTargetIds, getBatchSize(trx, 1000));

      for (const chunk of publishedIdChunks) {
        const relations = await selectAll(
          trx,
          joinTable.name,
          isIn(targetColumnName, chunk),
          getJoinTableOrderBy(joinTable, sourceColumnName)
        );
        if (relations.length === 0) {
          continue;
        }

        const newRelations: Array<Record<string, any>> = [];

        for (const relation of relations) {
          const newTargetId = getMappedValue(publishedToDraftMap, relation[targetColumnName]);
          if (!newTargetId) {
            continue;
          }

          const key = buildRelationKey(relation, sourceColumnName, newTargetId);
          if (existingKeys.has(key)) {
            continue;
          }

          existingKeys.add(key);

          const { id: _id, ...relationWithoutId } = relation;
          newRelations.push({
            ...relationWithoutId,
            [targetColumnName]: newTargetId,
          });
        }

        if (newRelations.length === 0) {
          continue;
        }

        assignMissingOrderColumnFromFallback(newRelations, {
          orderColumn: joinTable.inverseOrderColumnName,
          fallbackOrderColumn: joinTable.orderColumnName,
          groupByColumn: targetColumnName,
          tieBreakerColumn: sourceColumnName,
        });

        await insertRelationsWithDuplicateHandling({
          trx,
          tableName: joinTable.name,
          relations: newRelations,
          context: {
            reason: 'duplicate-draft-target-relation',
            sourceUid: model.uid,
            targetUid: uid,
          },
        });
      }
    }
  }
}

/**
 * Copy relations from this content type that target other content types (category 3)
 * Example: Article -> Categories/Tags
 */
async function copyRelationsToOtherContentTypes({
  trx,
  uid,
  publishedToDraftMap,
}: {
  trx: Transaction;
  uid: string;
  publishedToDraftMap: Map<number, number>;
}) {
  const meta = strapi.db.metadata.get(uid);
  if (!meta) return;

  const publishedIds = Array.from(publishedToDraftMap.keys());

  // Cache target publishedToDraftMap to avoid duplicate calls for same target
  const targetMapCache = new Map<string, Map<number, number> | null>();

  for (const [attributeName, attribute] of Object.entries(meta.attributes) as Array<
    [string, any]
  >) {
    if (attribute.type !== 'relation' || attribute.target === uid) {
      // Skip self-referential relations (handled by copyRelationsForContentType)
      continue;
    }

    const joinTable = attribute.joinTable;
    if (!joinTable) {
      continue;
    }

    // Skip component join tables - they are handled by copyComponentRelations
    if (joinTable.name.includes('_cmps')) {
      continue;
    }

    const { name: sourceColumnName } = joinTable.joinColumn;
    if (!joinTable.inverseJoinColumn) {
      continue;
    }
    const { name: targetColumnName } = joinTable.inverseJoinColumn;

    // Get target content type's publishedToDraftMap if it has draft/publish (cached)
    const targetUid = attribute.target;
    if (!targetMapCache.has(targetUid)) {
      const targetMeta = strapi.db.metadata.get(targetUid);
      const targetMap = await buildPublishedToDraftMap({
        trx,
        uid: targetUid,
        meta: targetMeta,
        options: { requireDraftAndPublish: true },
      });
      targetMapCache.set(targetUid, targetMap);
    }
    const targetPublishedToDraftMap = targetMapCache.get(targetUid);

    // Process in batches to avoid MySQL query size limits and SQLite expression tree limits
    const publishedIdsChunks = chunkArray(publishedIds, getBatchSize(trx, 1000));

    for (const publishedIdsChunk of publishedIdsChunks) {
      // Get relations where the source is a published entry of our content type (in batches)
      const relations = await selectAll(
        trx,
        joinTable.name,
        isIn(sourceColumnName, publishedIdsChunk),
        getJoinTableOrderBy(joinTable, sourceColumnName)
      );

      if (relations.length === 0) {
        continue;
      }

      // Create new relations pointing to draft entries
      // Remove the 'id' field to avoid duplicate key errors
      const newRelations = relations
        .map((relation) => {
          const newSourceId = getMappedValue(publishedToDraftMap, relation[sourceColumnName]);

          if (!newSourceId) {
            return null;
          }

          // Map target ID to draft if target has draft/publish enabled
          // This matches discard() behavior: drafts relate to drafts
          let newTargetId = relation[targetColumnName];
          if (targetPublishedToDraftMap) {
            const mappedTargetId = getMappedValue(
              targetPublishedToDraftMap,
              relation[targetColumnName]
            );
            if (mappedTargetId !== undefined) {
              newTargetId = mappedTargetId;
            }
            // If no draft mapping, keep published target (target might not have DP or was deleted)
            // This will be fixed by fixExistingDraftRelations if needed
          }

          // Create new relation object without the 'id' field
          const { id: _id, ...relationWithoutId } = relation;
          return {
            ...relationWithoutId,
            [sourceColumnName]: newSourceId,
            [targetColumnName]: newTargetId,
          };
        })
        .filter((relation): relation is Row => relation !== null);

      const { relations: safeRelations, skippedIds } = await filterRelationsWithExistingTargets({
        trx,
        targetUid,
        relations: newRelations as Array<Record<string, any>>,
        getTargetId: (relation) => relation[targetColumnName],
      });

      recordSkippedRelations(
        {
          sourceUid: uid,
          attributeName,
          targetUid,
          joinTable: joinTable.name,
        },
        skippedIds
      );

      if (safeRelations.length === 0) {
        continue;
      }

      // Check for existing relations to avoid duplicates (similar to copyRelationsFromOtherContentTypes)
      // This is important when the target doesn't have D&P, as copyRelationsFromOtherContentTypes
      // may have already created some relations
      const draftSourceIds = Array.from(publishedToDraftMap.values())
        .map((value) => normalizeId(value))
        .filter((value): value is number => value != null);

      const existingKeys = await getExistingRelationKeys({
        trx,
        joinTable,
        sourceColumnName,
        targetColumnName,
        filterIds: draftSourceIds,
      });

      // Filter out relations that already exist
      const relationsToInsert = safeRelations.filter((relation) => {
        const targetId = normalizeId(relation[targetColumnName]) ?? relation[targetColumnName];
        const key = buildRelationKey(relation, sourceColumnName, targetId);
        return !existingKeys.has(key);
      });

      if (relationsToInsert.length > 0) {
        assignMissingOrderColumnFromFallback(relationsToInsert as Array<Record<string, any>>, {
          orderColumn: joinTable.orderColumnName,
          fallbackOrderColumn: joinTable.inverseOrderColumnName,
          groupByColumn: sourceColumnName,
          tieBreakerColumn: targetColumnName,
        });

        await insertRelationsWithDuplicateHandling({
          trx,
          tableName: joinTable.name,
          relations: relationsToInsert,
          context: {
            reason: 'duplicate-relation-check',
            sourceUid: uid,
            targetUid,
          },
        });
      }
    }
  }
}

/**
 * Update JoinColumn relations (oneToOne, manyToOne foreign keys) to point to draft versions
 * This matches discard() behavior: when creating drafts, foreign keys should point to draft targets
 */
async function updateJoinColumnRelations({
  db,
  trx,
  uid,
}: {
  db: Database;
  trx: Transaction;
  uid: string;
}) {
  const meta = db.metadata.get(uid);
  if (!meta) {
    return;
  }

  // Create mapping from published entry ID to draft entry ID
  const publishedToDraftMap = await buildPublishedToDraftMap({ trx, uid, meta });

  if (!publishedToDraftMap || publishedToDraftMap.size === 0) {
    return;
  }

  // Cache target publishedToDraftMap to avoid duplicate calls for same target
  const targetMapCache = new Map<string, Map<number, number> | null>();

  // Find all JoinColumn relations (oneToOne, manyToOne without joinTable)
  for (const attribute of Object.values(meta.attributes) as any) {
    if (!isPersistedJoinColumnRelation(attribute)) {
      continue;
    }

    const joinColumn = attribute.joinColumn;
    if (!joinColumn) {
      continue;
    }

    const targetUid = attribute.target;
    const foreignKeyColumn = joinColumn.name;

    // Get target content type's publishedToDraftMap if it has draft/publish (cached)
    if (!targetMapCache.has(targetUid)) {
      const targetMeta = strapi.db.metadata.get(targetUid);
      const targetMap = await buildPublishedToDraftMap({
        trx,
        uid: targetUid,
        meta: targetMeta,
        options: { requireDraftAndPublish: true },
      });
      targetMapCache.set(targetUid, targetMap);
    }
    const targetPublishedToDraftMap = targetMapCache.get(targetUid);

    if (!targetPublishedToDraftMap) {
      // Target doesn't have draft/publish, foreign keys are fine as-is
      continue;
    }

    const draftIds = Array.from(publishedToDraftMap.values());
    if (draftIds.length === 0) {
      continue;
    }

    const draftIdsChunks = chunkArray(draftIds, getBatchSize(trx, 1000));

    for (const draftIdsChunk of draftIdsChunks) {
      // Get draft entries with their foreign key values
      const draftEntriesWithFk = await selectRows(
        trx,
        sql`select ${columnList(['id', foreignKeyColumn])} from ${table(meta.tableName)} where ${and(
          isIn('id', draftIdsChunk),
          sql`${column(foreignKeyColumn)} is not null`
        )}`
      );

      const updates = draftEntriesWithFk.reduce<
        Array<{ id: number | string; draftTargetId: number | string }>
      >((acc, draftEntry) => {
        const publishedTargetIdRaw = draftEntry[foreignKeyColumn];
        const normalizedPublishedTargetId = normalizeId(publishedTargetIdRaw);
        const draftTargetId =
          normalizedPublishedTargetId == null
            ? undefined
            : targetPublishedToDraftMap.get(normalizedPublishedTargetId);

        if (draftTargetId != null && normalizeId(draftTargetId) !== normalizedPublishedTargetId) {
          acc.push({ id: draftEntry.id as number | string, draftTargetId });
        }

        return acc;
      }, []);

      if (updates.length === 0) {
        continue;
      }

      const caseFragments = sql.join(
        updates.map(({ id, draftTargetId }) => sql`WHEN ${id} THEN ${draftTargetId}`),
        sql` `
      );

      await trx.execute(
        sql`UPDATE ${table(meta.tableName)} SET ${column(foreignKeyColumn)} = CASE ${column(
          'id'
        )} ${caseFragments} ELSE ${column(foreignKeyColumn)} END WHERE ${isIn(
          'id',
          updates.map(({ id }) => id)
        )}`
      );
    }
  }
}

/**
 * Fixes existing v4 draft entries' join table relations by converting published targets to draft targets.
 * This ensures that draft entries point to draft targets, not published ones.
 */
async function fixExistingDraftRelations({ trx, uid }: { trx: Transaction; uid: string }) {
  const meta = strapi.db.metadata.get(uid);
  if (!meta) {
    return;
  }

  // Get all draft entity IDs (including existing v4 drafts, not just newly created ones)
  const draftEntities = await selectRows(
    trx,
    sql`select ${column('id')} from ${table(meta.tableName)} where ${column('published_at')} is null`
  );

  if (draftEntities.length === 0) {
    return;
  }

  const draftIds = draftEntities.map((e) => Number(e.id));
  const draftIdsChunks = chunkArray(draftIds, getBatchSize(trx, 1000));
  const draftMapCache = new Map<string, Map<number, number> | null>();

  for (const [attributeName, attribute] of Object.entries(meta.attributes) as Array<
    [string, any]
  >) {
    if (attribute.type !== 'relation') {
      continue;
    }

    const joinTable = attribute.joinTable;
    if (!joinTable) {
      continue;
    }

    // Skip component join tables - they are handled by fixExistingDraftComponentRelations
    if (joinTable.name.includes('_cmps')) {
      continue;
    }

    // Skip self-referential relations - they're handled by copyRelationsForContentType
    if (attribute.target === uid) {
      continue;
    }

    const targetUid = attribute.target;
    if (!targetUid) {
      continue;
    }

    const targetContentType = strapi.contentTypes[targetUid];
    const targetHasDP = targetContentType?.options?.draftAndPublish;
    if (!targetHasDP) {
      continue;
    }

    const { name: sourceColumnName } = joinTable.joinColumn;
    if (!joinTable.inverseJoinColumn) {
      continue;
    }
    const { name: targetColumnName } = joinTable.inverseJoinColumn;

    // Get draft map for target to convert published targets to draft targets
    const targetDraftMap = await getDraftMapForTarget(trx, targetUid, draftMapCache);
    if (!targetDraftMap || targetDraftMap.size === 0) {
      continue;
    }

    // Get target publication states
    const targetMeta = strapi.db.metadata.get(targetUid);
    if (!targetMeta) {
      continue;
    }

    for (const draftIdsChunk of draftIdsChunks) {
      // Get all relations for these draft entries
      const relations = await selectRows(
        trx,
        sql`select ${columnList(['id', sourceColumnName, targetColumnName])} from ${table(
          joinTable.name
        )} where ${isIn(sourceColumnName, draftIdsChunk)}`
      );

      if (relations.length === 0) {
        continue;
      }

      const targetIds = [...new Set(relations.map((r) => r[targetColumnName]).filter(Boolean))];
      if (targetIds.length === 0) {
        continue;
      }

      const targets = await selectRows(
        trx,
        sql`select ${columnList(['id', 'published_at'])} from ${table(
          targetMeta.tableName
        )} where ${isIn('id', targetIds)}`
      );

      const targetPublicationState = new Map(
        targets.map((t) => [Number(t.id), t.published_at !== null ? 'published' : 'draft'])
      );

      // Find relations from draft entries to published targets and convert them
      const relationsToUpdate: Array<{
        relationId: number;
        sourceId: number;
        oldTargetId: number;
        newTargetId: number;
      }> = [];

      for (const relation of relations) {
        const targetId = Number(relation[targetColumnName]);
        const targetState = targetPublicationState.get(targetId);

        if (targetState === 'published') {
          // This is a relation from a draft entry to a published target - convert to draft target
          const draftTargetId = targetDraftMap.get(targetId);
          if (draftTargetId != null) {
            relationsToUpdate.push({
              relationId: relation.id,
              sourceId: Number(relation[sourceColumnName]),
              oldTargetId: targetId,
              newTargetId: draftTargetId,
            });
          }
        }
      }

      if (relationsToUpdate.length > 0) {
        debug(
          `[fixExistingDraftRelations] ${uid}: Converting ${relationsToUpdate.length} relations from draft entries to published targets -> draft targets (attribute: ${attributeName}, target: ${targetUid})`
        );

        const updateChunks = chunkArray(relationsToUpdate, getBatchSize(trx, 1000));
        for (const updateChunk of updateChunks) {
          // Preload existing relations for this chunk to avoid N+1 lookups.
          const existingRelationMap = await buildExistingRelationMap({
            trx,
            tableName: joinTable.name,
            sourceColumnName,
            targetColumnName,
            updates: updateChunk.map((update) => ({
              sourceId: update.sourceId,
              newTargetId: update.newTargetId,
            })),
            batchSize: getBatchSize(trx, 100),
          });

          for (const update of updateChunk) {
            try {
              // Check if relation to draft target already exists
              const key = `${update.sourceId}_${update.newTargetId}`;
              const existingRelationId = existingRelationMap.get(key);

              if (existingRelationId && existingRelationId !== update.relationId) {
                // If relation to draft target already exists, delete the published target relation
                await deleteById(trx, joinTable.name, update.relationId);
                debug(
                  `[fixExistingDraftRelations] ${uid}: Deleted relation ${update.relationId} (entry ${update.sourceId} -> published target ${update.oldTargetId}), draft relation already exists (-> ${update.newTargetId})`
                );
              } else {
                // Update the relation to point to draft target
                const updated = await updateById(trx, joinTable.name, update.relationId, {
                  [targetColumnName]: update.newTargetId,
                });
                if (updated > 0) {
                  debug(
                    `[fixExistingDraftRelations] ${uid}: Updated relation ${update.relationId} (entry ${update.sourceId} -> published target ${update.oldTargetId} -> draft target ${update.newTargetId})`
                  );
                }
              }
            } catch (error: any) {
              // If update fails due to duplicate key, try deleting the published target relation instead
              if (isDuplicateEntryError(error)) {
                await deleteById(trx, joinTable.name, update.relationId);
                debug(
                  `[fixExistingDraftRelations] ${uid}: Deleted relation ${update.relationId} due to duplicate key error (entry ${update.sourceId})`
                );
              } else {
                throw error;
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Fixes existing v4 draft entries' component relations by converting published targets to draft targets.
 * This ensures that draft components point to draft targets, not published ones.
 */
async function fixExistingDraftComponentRelations({ trx, uid }: { trx: Transaction; uid: string }) {
  const meta = strapi.db.metadata.get(uid);
  if (!meta) {
    return;
  }

  const contentType = strapi.contentTypes[uid as keyof typeof strapi.contentTypes] as any;
  const collectionName = contentType?.collectionName;
  if (!collectionName) {
    return;
  }

  const identifiers = strapi.db.metadata.identifiers;
  const joinTableName = getComponentJoinTableName(collectionName, identifiers);
  const entityIdColumn = getComponentJoinColumnEntityName(identifiers);
  const componentIdColumn = getComponentJoinColumnInverseName(identifiers);
  const componentTypeColumn = getComponentTypeColumn(identifiers);

  const hasTable = await strapi.db.hasTable(joinTableName, trx);
  if (!hasTable) {
    return;
  }

  // Get all draft entity IDs (including existing v4 drafts, not just newly created ones)
  const draftEntities = await selectRows(
    trx,
    sql`select ${column('id')} from ${table(meta.tableName)} where ${column('published_at')} is null`
  );

  if (draftEntities.length === 0) {
    return;
  }

  const draftIds = draftEntities.map((e) => Number(e.id));
  const draftIdsChunks = chunkArray(draftIds, getBatchSize(trx, 1000));

  for (const draftIdsChunk of draftIdsChunks) {
    // Get components that belong to draft entities
    const componentRelations = await selectAll(
      trx,
      joinTableName,
      isIn(entityIdColumn, draftIdsChunk)
    );

    if (componentRelations.length === 0) {
      continue;
    }

    const componentTypes = [...new Set(componentRelations.map((r) => r[componentTypeColumn]))];
    const draftMapCache = new Map<string, Map<number, number> | null>();

    for (const componentType of componentTypes) {
      const componentMeta = getComponentMetadataByUid(componentType);
      if (!componentMeta) continue;

      for (const [, attr] of Object.entries(componentMeta.attributes || {}) as Array<
        [string, any]
      >) {
        if (attr.type !== 'relation' || !attr.joinTable) continue;

        const targetUid = attr.target;
        if (!targetUid) continue;

        const targetContentType = strapi.contentTypes[targetUid];
        const targetHasDP = targetContentType?.options?.draftAndPublish;
        if (!targetHasDP) continue;

        const relationJoinTable = attr.joinTable.name;
        const sourceColumn = attr.joinTable.joinColumn.name;
        if (!attr.joinTable.inverseJoinColumn) {
          continue;
        }
        const targetColumn = attr.joinTable.inverseJoinColumn.name;

        const hasRelationTable = await strapi.db.hasTable(relationJoinTable, trx);
        if (!hasRelationTable) continue;

        // Get component IDs that belong to draft entities
        const componentIds = componentRelations
          .filter((r) => r[componentTypeColumn] === componentType)
          .map((r) => Number(r[componentIdColumn]));

        if (componentIds.length === 0) continue;

        // Get all relations for these components
        const relations = await selectRows(
          trx,
          sql`select ${columnList(['id', sourceColumn, targetColumn])} from ${table(
            relationJoinTable
          )} where ${isIn(sourceColumn, componentIds)}`
        );

        if (relations.length === 0) continue;

        // Get target publication states
        const targetMeta = strapi.db.metadata.get(targetUid);
        if (!targetMeta) continue;

        const targetIds = [...new Set(relations.map((r) => r[targetColumn]).filter(Boolean))];
        if (targetIds.length === 0) continue;

        const targets = await selectRows(
          trx,
          sql`select ${columnList(['id', 'published_at'])} from ${table(
            targetMeta.tableName
          )} where ${isIn('id', targetIds)}`
        );

        const targetPublicationState = new Map(
          targets.map((t) => [Number(t.id), t.published_at !== null ? 'published' : 'draft'])
        );

        // Get draft map for target to convert published targets to draft targets
        const targetDraftMap = await getDraftMapForTarget(trx, targetUid, draftMapCache);
        if (!targetDraftMap || targetDraftMap.size === 0) continue;

        // Find relations from draft components to published targets and convert them
        const relationsToUpdate: Array<{
          relationId: number;
          componentId: number;
          oldTargetId: number;
          newTargetId: number;
        }> = [];

        for (const relation of relations) {
          const targetId = Number(relation[targetColumn]);
          const targetState = targetPublicationState.get(targetId);

          if (targetState === 'published') {
            // This is a relation from a draft component to a published target - convert to draft target
            const draftTargetId = targetDraftMap.get(targetId);
            if (draftTargetId != null) {
              relationsToUpdate.push({
                relationId: relation.id,
                componentId: Number(relation[sourceColumn]),
                oldTargetId: targetId,
                newTargetId: draftTargetId,
              });
            }
          }
        }

        if (relationsToUpdate.length > 0) {
          debug(
            `[fixExistingDraftComponentRelations] ${uid}: Converting ${relationsToUpdate.length} relations from draft components to published targets -> draft targets (component type: ${componentType}, target: ${targetUid})`
          );

          const updateChunks = chunkArray(relationsToUpdate, getBatchSize(trx, 1000));
          for (const updateChunk of updateChunks) {
            // Preload existing relations for this chunk to avoid N+1 lookups.
            const existingRelationMap = await buildExistingRelationMap({
              trx,
              tableName: relationJoinTable,
              sourceColumnName: sourceColumn,
              targetColumnName: targetColumn,
              updates: updateChunk.map((update) => ({
                sourceId: update.componentId,
                newTargetId: update.newTargetId,
              })),
              batchSize: getBatchSize(trx, 100),
            });

            for (const update of updateChunk) {
              try {
                // Check if relation to draft target already exists
                const key = `${update.componentId}_${update.newTargetId}`;
                const existingRelationId = existingRelationMap.get(key);

                if (existingRelationId && existingRelationId !== update.relationId) {
                  // If relation to draft target already exists, delete the published target relation
                  await deleteById(trx, relationJoinTable, update.relationId);
                  debug(
                    `[fixExistingDraftComponentRelations] ${uid}: Deleted relation ${update.relationId} (component ${update.componentId} -> published target ${update.oldTargetId}), draft relation already exists (-> ${update.newTargetId})`
                  );
                } else {
                  // Update the relation to point to draft target
                  const updated = await updateById(trx, relationJoinTable, update.relationId, {
                    [targetColumn]: update.newTargetId,
                  });
                  if (updated > 0) {
                    debug(
                      `[fixExistingDraftComponentRelations] ${uid}: Updated relation ${update.relationId} (component ${update.componentId} -> published target ${update.oldTargetId} -> draft target ${update.newTargetId})`
                    );
                  }
                }
              } catch (error: any) {
                // If update fails due to duplicate key, try deleting the published target relation instead
                if (isDuplicateEntryError(error)) {
                  await deleteById(trx, relationJoinTable, update.relationId);
                  debug(
                    `[fixExistingDraftComponentRelations] ${uid}: Deleted relation ${update.relationId} due to duplicate key error (component ${update.componentId})`
                  );
                } else {
                  throw error;
                }
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Fix published entities' component relations so they point to published targets (not draft).
 * After duplicating nested components, the published tree keeps the original components;
 * their relation _lnk rows must point to published targets so the published view resolves them.
 */
async function fixPublishedComponentRelationTargets({
  trx,
  uid,
}: {
  trx: Transaction;
  uid: string;
}) {
  const meta = strapi.db.metadata.get(uid);
  if (!meta) return;

  const contentType = strapi.contentTypes[uid as keyof typeof strapi.contentTypes] as any;
  const collectionName = contentType?.collectionName;
  if (!collectionName) return;

  const identifiers = strapi.db.metadata.identifiers;
  const joinTableName = getComponentJoinTableName(collectionName, identifiers);
  const entityIdColumn = getComponentJoinColumnEntityName(identifiers);
  const componentIdColumn = getComponentJoinColumnInverseName(identifiers);
  const componentTypeColumn = getComponentTypeColumn(identifiers);

  if (!(await ensureTableExists(trx, joinTableName))) return;

  const publishedIds = (
    await selectRows(
      trx,
      sql`select ${column('id')} from ${table(meta.tableName)} where ${column(
        'published_at'
      )} is not null`
    )
  ).map((r) => Number(r.id));
  if (publishedIds.length === 0) return;

  const reverseMapCache = new Map<string, Map<number, number> | null>();

  const typeToIds = new Map<string, Set<number>>();
  let currentLevelByType = new Map<string, number[]>();
  currentLevelByType.set(uid, publishedIds);
  const maxLevels = 10;
  for (let level = 0; level < maxLevels; level += 1) {
    const nextLevelByType = new Map<string, number[]>();
    if (level === 0) {
      const chunks = chunkArray(publishedIds, getBatchSize(trx, 1000));
      for (const chunk of chunks) {
        const rows = await selectRows(
          trx,
          sql`select ${columnList([componentIdColumn, componentTypeColumn])} from ${table(
            joinTableName
          )} where ${isIn(entityIdColumn, chunk)}`
        );
        for (const row of rows) {
          const type = row[componentTypeColumn];
          const id = Number(row[componentIdColumn]);
          if (!type || Number.isNaN(id)) continue;
          if (!typeToIds.has(type)) typeToIds.set(type, new Set());
          typeToIds.get(type)!.add(id);
          if (!nextLevelByType.has(type)) nextLevelByType.set(type, []);
          nextLevelByType.get(type)!.push(id);
        }
      }
    } else {
      for (const [compType, ids] of currentLevelByType.entries()) {
        if (compType === uid) continue;
        const compSchema = strapi.components[compType as keyof typeof strapi.components] as any;
        if (!compSchema?.collectionName) continue;
        const nestedTable = getComponentJoinTableName(compSchema.collectionName, identifiers);
        if (!(await ensureTableExists(trx, nestedTable))) continue;
        const idChunks = chunkArray(ids, getBatchSize(trx, 1000));
        for (const idChunk of idChunks) {
          const rows = await selectRows(
            trx,
            sql`select ${columnList([componentIdColumn, componentTypeColumn])} from ${table(
              nestedTable
            )} where ${isIn(entityIdColumn, idChunk)}`
          );
          for (const row of rows) {
            const type = row[componentTypeColumn];
            const id = Number(row[componentIdColumn]);
            if (!type || Number.isNaN(id)) continue;
            if (!typeToIds.has(type)) typeToIds.set(type, new Set());
            typeToIds.get(type)!.add(id);
            if (!nextLevelByType.has(type)) nextLevelByType.set(type, []);
            nextLevelByType.get(type)!.push(id);
          }
        }
      }
    }
    if (nextLevelByType.size === 0) break;
    currentLevelByType = nextLevelByType;
  }

  for (const [componentType, componentIds] of typeToIds.entries()) {
    const componentMeta = getComponentMetadataByUid(componentType);
    if (!componentMeta) continue;
    const ids = Array.from(componentIds);
    if (ids.length === 0) continue;

    for (const [, attr] of Object.entries(componentMeta.attributes || {}) as Array<[string, any]>) {
      if (attr.type !== 'relation' || !attr.joinTable) continue;
      const targetUid = attr.target;
      if (!targetUid) continue;
      const targetContentType = strapi.contentTypes[targetUid];
      if (!targetContentType?.options?.draftAndPublish) continue;

      const relationJoinTable = attr.joinTable.name;
      const sourceColumn = attr.joinTable.joinColumn.name;
      if (!attr.joinTable.inverseJoinColumn) {
        continue;
      }
      const targetColumn = attr.joinTable.inverseJoinColumn.name;
      if (!(await ensureTableExists(trx, relationJoinTable))) continue;

      const relations = await selectRows(
        trx,
        sql`select ${columnList(['id', sourceColumn, targetColumn])} from ${table(
          relationJoinTable
        )} where ${isIn(sourceColumn, ids)}`
      );
      if (relations.length === 0) continue;

      const targetMeta = strapi.db.metadata.get(targetUid);
      if (!targetMeta) continue;
      const targetIdList = [...new Set(relations.map((r) => r[targetColumn]).filter(Boolean))];
      if (targetIdList.length === 0) continue;

      const targets = await selectRows(
        trx,
        sql`select ${columnList(['id', 'published_at'])} from ${table(
          targetMeta.tableName
        )} where ${isIn('id', targetIdList)}`
      );
      const targetState = new Map(
        targets.map((t) => [Number(t.id), t.published_at !== null ? 'published' : 'draft'])
      );
      const draftToPublished = await getDraftToPublishedMap(trx, targetUid, reverseMapCache);
      if (!draftToPublished || draftToPublished.size === 0) continue;

      const relationsToUpdate: Array<{
        relationId: number;
        sourceId: number;
        oldTargetId: number;
        newTargetId: number;
      }> = [];
      for (const relation of relations) {
        const targetId = Number(relation[targetColumn]);
        if (targetState.get(targetId) !== 'draft') continue;
        const publishedId = draftToPublished.get(targetId);
        if (publishedId == null) continue;
        relationsToUpdate.push({
          relationId: relation.id,
          sourceId: Number(relation[sourceColumn]),
          oldTargetId: targetId,
          newTargetId: publishedId,
        });
      }

      if (relationsToUpdate.length > 0) {
        const updateChunks = chunkArray(relationsToUpdate, getBatchSize(trx, 100));
        for (const updateChunk of updateChunks) {
          const existingRelationMap = await buildExistingRelationMap({
            trx,
            tableName: relationJoinTable,
            sourceColumnName: sourceColumn,
            targetColumnName: targetColumn,
            updates: updateChunk.map((u) => ({ sourceId: u.sourceId, newTargetId: u.newTargetId })),
            batchSize: getBatchSize(trx, 100),
          });

          for (const update of updateChunk) {
            const key = `${update.sourceId}_${update.newTargetId}`;
            const existingRelationId = existingRelationMap.get(key);

            if (existingRelationId != null && existingRelationId !== update.relationId) {
              await deleteById(trx, relationJoinTable, update.relationId);
              continue;
            }
            try {
              await updateById(trx, relationJoinTable, update.relationId, {
                [targetColumn]: update.newTargetId,
              });
              existingRelationMap.set(key, update.relationId);
            } catch (error: any) {
              if (isDuplicateEntryError(error)) {
                await deleteById(trx, relationJoinTable, update.relationId);
              } else {
                throw error;
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Copy component relations from published entries to draft entries
 */
async function copyComponentRelations({
  trx,
  uid,
  publishedToDraftMap,
}: {
  trx: Transaction;
  uid: string;
  publishedToDraftMap: Map<number, number>;
}) {
  const meta = strapi.db.metadata.get(uid);
  if (!meta) {
    return;
  }

  // Get collectionName from content type schema (Meta only has tableName which may be shortened)
  const contentType = strapi.contentTypes[uid as keyof typeof strapi.contentTypes] as any;
  const collectionName = contentType?.collectionName;
  if (!collectionName) {
    return;
  }

  const identifiers = strapi.db.metadata.identifiers;
  const joinTableName = getComponentJoinTableName(collectionName, identifiers);
  const entityIdColumn = getComponentJoinColumnEntityName(identifiers);
  const componentIdColumn = getComponentJoinColumnInverseName(identifiers);
  const componentTypeColumn = getComponentTypeColumn(identifiers);
  const fieldColumn = identifiers.FIELD_COLUMN;

  // Check if component join table exists
  const hasTable = await strapi.db.hasTable(joinTableName, trx);
  if (!hasTable) {
    return;
  }

  const publishedIds = Array.from(publishedToDraftMap.keys());

  // Process in batches to avoid MySQL query size limits and SQLite expression tree limits
  const publishedIdsChunks = chunkArray(publishedIds, getBatchSize(trx, 1000));

  const componentTargetDraftMapCache = new Map<string, Map<number, number> | null>();
  const componentTargetReverseMapCache = new Map<string, Map<number, number> | null>();

  for (const publishedIdsChunk of publishedIdsChunks) {
    // Get component relations for published entries
    const componentRelations = await selectAll(
      trx,
      joinTableName,
      isIn(entityIdColumn, publishedIdsChunk)
    );

    if (componentRelations.length === 0) {
      continue;
    }

    const componentCloneCache = new Map<string, Map<string, number>>();
    const clonedComponentPairsCache: ClonedComponentPairsCache = new Map();
    const componentHierarchyCaches: ComponentHierarchyCaches = {
      parentInstanceCache: new Map(),
      ancestorDpCache: new Map(),
      parentDpCache: new Map(),
    };

    // Only fills lookups made with `excludeUid = uid` (the filter below). Ancestor lookups for
    // components nested two or more levels deep (`hasDraftPublishAncestorForComponent`, no
    // `excludeUid`) are not prefetched and still query per instance.
    await prefetchComponentParentInstances(
      trx,
      identifiers,
      componentRelations,
      uid,
      componentHierarchyCaches
    );

    // Filter component relations: only propagate if component's parent in the component hierarchy doesn't have draft/publish
    // This matches discardDraft() behavior via createComponentRelationFilter (document-service/components.ts)
    //
    // The logic: find what contains this component instance (could be a content type or another component).
    // If it's a component, recursively check its parents. If any parent in the chain has DP, filter out the relation.
    // Filter in batches to cap memory use and DB fan-out when relations are large.
    const filteredComponentRelations: Array<Record<string, any> | null> = [];
    const filterBatches = chunkArray(componentRelations, getBatchSize(trx, 100));
    for (const batch of filterBatches) {
      const batchResults = await Promise.all(
        batch.map(async (relation) => {
          const componentId = relation[componentIdColumn];
          const componentType = relation[componentTypeColumn];
          const entityId = relation[entityIdColumn];

          const componentSchema = strapi.components[
            componentType as keyof typeof strapi.components
          ] as any;

          if (!componentSchema) {
            debug(
              `[copyComponentRelations] ${uid}: Keeping relation - unknown component type ${componentType} (entity: ${entityId}, componentId: ${componentId})`
            );
            return relation;
          }

          const componentParent = await findComponentParentInstance(
            trx,
            identifiers,
            componentSchema.uid,
            componentId,
            uid,
            componentHierarchyCaches
          );

          if (!componentParent) {
            debug(
              `[copyComponentRelations] ${uid}: Keeping relation - component ${componentType} (id: ${componentId}) is directly on entity ${entityId} (no nested parent found)`
            );
            return relation;
          }

          debug(
            `[copyComponentRelations] ${uid}: Component ${componentType} (id: ${componentId}, entity: ${entityId}) has parent in hierarchy: ${componentParent.uid} (parentId: ${componentParent.parentId})`
          );

          const hasDPParent = await hasDraftPublishAncestorForParent(
            trx,
            identifiers,
            componentParent,
            componentHierarchyCaches
          );

          if (hasDPParent) {
            debug(
              `[copyComponentRelations] Filtering: component ${componentType} (id: ${componentId}, entity: ${entityId}) has DP parent in hierarchy (${componentParent.uid})`
            );
            return null;
          }

          debug(
            `[copyComponentRelations] ${uid}: Keeping relation - component ${componentType} (id: ${componentId}, entity: ${entityId}) has no DP parent in hierarchy`
          );

          return relation;
        })
      );

      filteredComponentRelations.push(...batchResults);
    }

    // Filter out null values (filtered relations)
    const relationsToProcess = filteredComponentRelations.filter(Boolean) as Array<
      Record<string, any>
    >;

    const filteredCount = componentRelations.length - relationsToProcess.length;
    if (filteredCount > 0) {
      debug(
        `[copyComponentRelations] ${uid}: Filtered ${filteredCount} of ${componentRelations.length} component relations (removed ${filteredCount} with DP parents)`
      );
    }

    // Create new component relations for draft entries
    // Remove the 'id' field to avoid duplicate key errors
    const mappedRelations = (
      await Promise.all(
        relationsToProcess.map(async (relation) => {
          const newEntityId = getMappedValue(publishedToDraftMap, relation[entityIdColumn]);

          if (!newEntityId) {
            return null;
          }

          const componentId = relation[componentIdColumn];
          const componentType = relation[componentTypeColumn];
          const componentKey = `${componentId}:${newEntityId}`;

          let cloneMap = componentCloneCache.get(componentType);
          if (!cloneMap) {
            cloneMap = new Map();
            componentCloneCache.set(componentType, cloneMap);
          }

          let newComponentId = cloneMap.get(componentKey);

          if (!newComponentId) {
            newComponentId = await cloneComponentInstance({
              trx,
              componentUid: componentType,
              componentId: Number(componentId),
              parentUid: uid,
              parentPublishedToDraftMap: publishedToDraftMap,
              draftMapCache: componentTargetDraftMapCache,
              clonedComponentPairsCache,
              isForDraftEntity: true,
              reverseMapCache: componentTargetReverseMapCache,
            });

            cloneMap.set(componentKey, newComponentId);
          }

          const { id: _id, ...relationWithoutId } = relation;
          return {
            ...relationWithoutId,
            [entityIdColumn]: newEntityId,
            [componentIdColumn]: newComponentId,
          };
        })
      )
    ).filter(Boolean) as Array<Record<string, any>>;

    // Deduplicate relations based on the unique constraint columns
    // This prevents duplicates within the same batch that could cause conflicts
    const uniqueKeyMap = new Map<string, Record<string, any>>();
    for (const relation of mappedRelations) {
      const uniqueKey = `${relation[entityIdColumn]}_${relation[componentIdColumn]}_${relation[fieldColumn]}_${relation[componentTypeColumn]}`;
      if (!uniqueKeyMap.has(uniqueKey)) {
        uniqueKeyMap.set(uniqueKey, relation);
      }
    }
    const deduplicatedRelations = Array.from(uniqueKeyMap.values());

    if (deduplicatedRelations.length === 0) {
      continue;
    }

    // Check which relations already exist in the database to avoid conflicts
    // We need to check all unique constraint columns (entity_id, cmp_id, field, component_type)
    // Batch the check to avoid SQLite expression tree depth limits
    // Use smaller batches for OR queries (50 for SQLite, 100 for others)
    const batchSize = getBatchSize(trx, 50);
    const relationChunks = chunkArray(deduplicatedRelations, batchSize);
    const existingKeys = new Set<string>();

    for (const relationChunk of relationChunks) {
      const existingRelations = await selectRows(
        trx,
        sql`select ${columnList([
          entityIdColumn,
          componentIdColumn,
          fieldColumn,
          componentTypeColumn,
        ])} from ${table(joinTableName)} where ${or(
          // Build OR conditions for each relation in this chunk
          relationChunk.map((relation) =>
            equals({
              [entityIdColumn]: relation[entityIdColumn],
              [componentIdColumn]: relation[componentIdColumn],
              [fieldColumn]: relation[fieldColumn],
              [componentTypeColumn]: relation[componentTypeColumn],
            })
          )
        )}`
      );

      // Add existing relation keys to the set
      for (const existing of existingRelations) {
        const key = `${existing[entityIdColumn]}_${existing[componentIdColumn]}_${existing[fieldColumn]}_${existing[componentTypeColumn]}`;
        existingKeys.add(key);
      }
    }

    // Filter out relations that already exist
    const newComponentRelations = deduplicatedRelations.filter((relation) => {
      const key = `${relation[entityIdColumn]}_${relation[componentIdColumn]}_${relation[fieldColumn]}_${relation[componentTypeColumn]}`;
      return !existingKeys.has(key);
    });

    if (newComponentRelations.length > 0) {
      // Insert component relations with PostgreSQL-specific ON CONFLICT handling
      // Component relations use a different conflict resolution than regular relations
      if (strapi.db.connection.client === 'postgres') {
        // PostgreSQL: Batch insert with ON CONFLICT DO NOTHING for better throughput.
        const relationChunks = chunkArray(newComponentRelations, getBatchSize(trx, 500));
        let insertedCount = 0;
        for (const relationChunk of relationChunks) {
          await trx.execute(
            insertStatement(strapi.db, joinTableName, relationChunk, {
              ignoreDuplicates: [
                entityIdColumn,
                componentIdColumn,
                fieldColumn,
                componentTypeColumn,
              ],
            })
          );
          insertedCount += relationChunk.length;
        }
        if (insertedCount > 0) {
          debug(
            `[copyComponentRelations] ${uid}: Attempted to insert ${insertedCount} component relations (duplicates ignored)`
          );
        }
      } else {
        // MySQL and SQLite: use standard insert with duplicate handling
        await insertRelationsWithDuplicateHandling({
          trx,
          tableName: joinTableName,
          relations: newComponentRelations,
          context: {
            reason: 'component-relation-insert',
            sourceUid: uid,
          },
        });
      }
    }

    // Copy media morph rows for cloned components so draft components have the same media as published
    const morphInfo = getUploadMorphTableInfo();
    if (morphInfo) {
      for (const [componentType, cloneMap] of clonedComponentPairsCache.entries()) {
        const pairs: Array<{ originalId: number; draftId: number }> = [];
        for (const [key, newComponentId] of cloneMap.entries()) {
          const originalId = Number(key.split(':')[0]);
          if (!Number.isNaN(originalId)) {
            pairs.push({ originalId, draftId: newComponentId });
          }
        }
        if (pairs.length > 0) {
          await copyMorphRowsByPairs({
            trx,
            tableName: morphInfo.tableName,
            columnToRewrite: morphInfo.relatedIdColumnName,
            pairs,
            filter: {
              column: morphInfo.relatedTypeColumnName,
              value: componentType,
            },
            contextReason: 'media-morph-draft-components',
          });
        }
      }
    }

    // Copy any other morph relations where cloned components are the source (morphToOne/morphToMany)
    await copySourceSideMorphRelationsForClonedComponents({
      trx,
      clonedComponentPairsCache,
    });
  }
}

/**
 * 2 pass migration to create the draft entries for all the published entries.
 * And then copy relations directly using database queries.
 */
const migrateUp = async (trx: Transaction, db: Database) => {
  strapi.log.info('[discard-drafts] Migration started');
  const dpModels = [];
  for (const meta of db.metadata.values()) {
    const hasDP = await hasDraftAndPublish(trx, meta);
    if (hasDP) {
      dpModels.push(meta);
    }
  }

  debug(`Found ${dpModels.length} draft/publish content types to process`);

  /**
   * Create plain draft entries for all the entries that were published.
   */
  strapi.log.info('[discard-drafts] Stage 1/5 – cloning published entries into draft rows');
  for (const model of dpModels) {
    debug(` • cloning scalars for ${model.uid}`);
    await copyPublishedEntriesToDraft({ db, trx, uid: model.uid });
  }
  strapi.log.info('[discard-drafts] Stage 1/5 complete');

  /**
   * Copy relations from published entries to draft entries using direct database queries.
   * This is much more efficient than calling discardDraft for each entry.
   */
  strapi.log.info('[discard-drafts] Stage 2/5 – copying relations and components to drafts');
  for (const model of dpModels) {
    debug(` • copying relations for ${model.uid}`);
    await copyRelationsToDrafts({ db, trx, uid: model.uid });
  }
  flushSkippedRelationLogs();
  strapi.log.info('[discard-drafts] Stage 2/5 complete');

  /**
   * Fix existing v4 draft entries' join table relations to ensure they point to draft targets.
   * In v4, draft entries might have had relations pointing to published targets. These need
   * to be converted to point to the draft versions of those targets.
   */
  strapi.log.info('[discard-drafts] Stage 3/5 – fixing existing draft relations');
  for (const model of dpModels) {
    debug(` • fixing existing draft relations for ${model.uid}`);
    await fixExistingDraftRelations({ trx, uid: model.uid });
  }
  strapi.log.info('[discard-drafts] Stage 3/5 complete');

  /**
   * Fix existing v4 draft entries' component relations to ensure they point to draft targets.
   * In v4, draft entries might have had components pointing to published targets. These need
   * to be converted to point to the draft versions of those targets.
   */
  strapi.log.info('[discard-drafts] Stage 4/5 – fixing existing draft component relations');
  for (const model of dpModels) {
    debug(` • fixing existing draft component relations for ${model.uid}`);
    await fixExistingDraftComponentRelations({ trx, uid: model.uid });
  }
  strapi.log.info('[discard-drafts] Stage 4/5 complete');

  /**
   * Fix published entities' component relations to point to published targets (not draft).
   * Ensures the published view can resolve nested component relations after duplication.
   */
  strapi.log.info(
    '[discard-drafts] Stage 4b/5 – fixing published component relations to published targets'
  );
  for (const model of dpModels) {
    debug(` • fixing published component relations for ${model.uid}`);
    await fixPublishedComponentRelationTargets({ trx, uid: model.uid });
  }
  strapi.log.info('[discard-drafts] Stage 4b/5 complete');

  /**
   * Update JoinColumn relations (foreign keys) to point to draft versions
   * This matches discard() behavior: drafts relate to drafts
   */
  strapi.log.info('[discard-drafts] Stage 5/5 – updating foreign key references to draft targets');
  for (const model of dpModels) {
    debug(` • updating join columns for ${model.uid}`);
    await updateJoinColumnRelations({ db, trx, uid: model.uid });
  }
  strapi.log.info('[discard-drafts] Stage 5/5 complete');

  strapi.log.info('[discard-drafts] Migration completed successfully');
};

/**
 * Load a batch of versions to discard.
 *
 * Versions with only a draft version will be ignored.
 * Only versions with a published version (which always have a draft version) will be discarded.
 */
export async function* getBatchToDiscard({
  db,
  trx,
  uid,
  defaultBatchSize = 1000,
}: {
  db: Database;
  trx: Transaction;
  uid: string;
  defaultBatchSize?: number;
}) {
  const batchSize = Math.min(defaultBatchSize, db.dialect.getBatchInsertSize());
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    // Look for the published entries to discard
    const batch: DocumentVersion[] = await db
      .queryBuilder(uid)
      .select(['id', 'documentId', 'locale'])
      .where({ publishedAt: { $ne: null } })
      .limit(batchSize)
      .offset(offset)
      .orderBy('id')
      .transacting(trx)
      .execute();

    if (batch.length < batchSize) {
      hasMore = false;
    }

    offset += batchSize;
    yield batch;
  }
}

export const discardDocumentDrafts: Migration = {
  name: 'core::5.0.0-discard-drafts',
  async up(trx, db) {
    await migrateUp(trx, db);
  },
  async down() {
    throw new Error('not implemented');
  },
};
