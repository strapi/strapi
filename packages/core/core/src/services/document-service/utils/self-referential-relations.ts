import { keyBy, omit } from 'lodash';
import type { Data, UID } from '@strapi/types';
import { sql } from '@strapi/database';
import type { JoinTable, Transaction } from '@strapi/database';

import {
  and,
  assignments,
  batchInsert,
  column,
  equals,
  isIn,
  isNotIn,
  selectRows,
  type Row,
} from '../../../utils/sql';

interface VersionEntry {
  id: Data.ID;
  locale: string;
}

interface RelationData {
  joinTable: JoinTable;
  relations: Record<string, unknown>[];
  remap?: {
    source: boolean;
    target: boolean;
  };
}

type TargetStatus = 'draft' | 'published';

const entryKey = (entry: { document_id: unknown; locale: unknown }) =>
  `${String(entry.document_id)}:${String(entry.locale)}`;

const getCounterparts = async (
  trx: Transaction,
  tableName: string,
  idsToResolve: unknown[],
  status: TargetStatus
): Promise<Record<string, Data.ID>> => {
  const ids = [...new Set(idsToResolve.map((id) => String(id)))];

  if (ids.length === 0) {
    return {};
  }

  const selectEntries = sql`select ${column('id')}, ${column('document_id')}, ${column(
    'locale'
  )} from ${strapi.db.table(tableName)}`;

  const drafts = await selectRows<{ id: Data.ID; document_id: unknown; locale: unknown }>(
    trx,
    sql`${selectEntries} where ${isIn('id', ids)}`
  );

  if (drafts.length === 0) {
    return {};
  }

  const documentIds = [...new Set(drafts.map((entry) => entry.document_id))];

  const publishedAtCondition =
    status === 'published'
      ? sql`${column('published_at')} is not null`
      : sql`${column('published_at')} is null`;

  const counterparts = await selectRows<{ id: Data.ID; document_id: unknown; locale: unknown }>(
    trx,
    sql`${selectEntries} where ${and(isIn('document_id', documentIds), publishedAtCondition)}`
  );

  const counterpartByDocument = keyBy(counterparts, entryKey);

  return drafts.reduce((acc: Record<string, Data.ID>, draft) => {
    const counterpart = counterpartByDocument[entryKey(draft)];

    if (counterpart) {
      acc[String(draft.id)] = counterpart.id;
    }

    return acc;
  }, {});
};

/**
 * Preserves self-referential relations during publish/discard operations.
 *
 * When publishing or discarding a draft, self-referential relations (where both sides
 * of the relation belong to the same content type) are lost because:
 *
 * 1. The old entry is deleted
 * 2. A new entry is created with relations resolved via documentId → entity ID mapping
 * 3. At mapping time, the old entity is already deleted and the new one doesn't exist yet
 * 4. The relation is silently dropped
 *
 * This utility:
 * 1. Captures self-referential join table rows before deletion
 * 2. Remaps old entity IDs to new entity IDs after creation
 * 3. Inserts the remapped relations
 */

/**
 * Loads self-referential relations from source entries before they are deleted/recreated.
 */
const load = async (
  uid: UID.ContentType,
  sourceEntries: VersionEntry[],
  targetStatus: TargetStatus
): Promise<RelationData[]> => {
  const updates: RelationData[] = [];
  const dbModel = strapi.db.metadata.get(uid);

  await strapi.db.transaction(async ({ trx }) => {
    for (const attribute of Object.values(dbModel.attributes) as any) {
      if (attribute.type !== 'relation' || attribute.target !== uid) {
        continue;
      }

      // Bidirectional inverse side (e.g. `children` mappedBy `parent`) shares the same physical
      // join table as the owning attribute; processing both would duplicate rows and inserts.
      if (attribute.mappedBy) {
        continue;
      }

      const joinTable = attribute.joinTable;
      if (!joinTable) {
        continue;
      }

      const { name: sourceColumnName } = joinTable.joinColumn;
      const { name: targetColumnName } = joinTable.inverseJoinColumn;

      const sourceIds = sourceEntries.map((entry) => String(entry.id));

      // Load relations where both source and target are among the entries being processed.
      // These are the self-referential relations that would be lost during the
      // delete-and-recreate cycle.
      const selectJoinRows = sql`select * from ${strapi.db.table(joinTable.name)}`;
      const selfRelations = await selectRows(
        trx,
        sql`${selectJoinRows} where ${and(
          isIn(sourceColumnName, sourceIds),
          isIn(targetColumnName, sourceIds)
        )}`
      );

      if (selfRelations.length > 0) {
        updates.push({
          joinTable,
          relations: selfRelations,
          remap: { source: true, target: true },
        });
      }

      // Use rows from the state being copied as the source of truth for one-sided
      // self-relations. Publishing maps untouched targets to published counterparts and drops
      // draft-only targets; discarding maps untouched targets to draft counterparts. This avoids
      // restoring stale old rows that were removed from the copied state.
      // One transaction is one connection. Overlapping selects on it make
      // node-postgres warn, and pg 9 rejects the second query.
      const sourceDraftRelations = await selectRows(
        trx,
        sql`${selectJoinRows} where ${and(
          isIn(sourceColumnName, sourceIds),
          isNotIn(targetColumnName, sourceIds)
        )}`
      );
      const targetDraftRelations = await selectRows(
        trx,
        sql`${selectJoinRows} where ${and(
          isIn(targetColumnName, sourceIds),
          isNotIn(sourceColumnName, sourceIds)
        )}`
      );

      const targetCounterparts = await getCounterparts(
        trx,
        dbModel.tableName,
        sourceDraftRelations.map((relation) => relation[targetColumnName]),
        targetStatus
      );
      const sourceCounterparts = await getCounterparts(
        trx,
        dbModel.tableName,
        targetDraftRelations.map((relation) => relation[sourceColumnName]),
        targetStatus
      );

      if (sourceDraftRelations.length > 0) {
        const relations = sourceDraftRelations
          .map((relation) => {
            const targetCounterpart = targetCounterparts[String(relation[targetColumnName])];

            if (targetCounterpart == null) {
              return null;
            }

            return { ...relation, [targetColumnName]: targetCounterpart };
          })
          .filter(Boolean) as Record<string, unknown>[];

        if (relations.length > 0) {
          updates.push({
            joinTable,
            relations,
            remap: { source: true, target: false },
          });
        }
      }

      if (targetDraftRelations.length > 0) {
        const relations = targetDraftRelations
          .map((relation) => {
            const sourceCounterpart = sourceCounterparts[String(relation[sourceColumnName])];

            if (sourceCounterpart == null) {
              return null;
            }

            return { ...relation, [sourceColumnName]: sourceCounterpart };
          })
          .filter(Boolean) as Record<string, unknown>[];

        if (relations.length > 0) {
          updates.push({
            joinTable,
            relations,
            remap: { source: false, target: true },
          });
        }
      }

      // One-sided rows from the replaced state are intentionally not restored here. The rows
      // captured above represent the current logical relation set; restoring stale old rows can
      // resurrect relations that were removed before publishing or discarding.
    }
  });

  return updates;
};

/**
 * Syncs self-referential relations by remapping old entry IDs to new entry IDs
 * and inserting the remapped relations into the join table.
 */
const sync = async (
  sourceEntries: VersionEntry[],
  targetEntries: VersionEntry[],
  relationData: RelationData[]
) => {
  if (relationData.length === 0) return;

  const targetEntriesByLocale = keyBy(targetEntries, 'locale');

  // Keys stringified for object lookup; values keep the original DB type so PostgreSQL integer columns receive integers, not strings
  const idMapping = sourceEntries.reduce(
    (acc, sourceEntry) => {
      const targetEntry = targetEntriesByLocale[sourceEntry.locale];
      if (!targetEntry) return acc;
      acc[String(sourceEntry.id)] = targetEntry.id;
      return acc;
    },
    {} as Record<string, Data.ID>
  );

  const batchSize = strapi.db.dialect.getBatchInsertSize();

  await strapi.db.transaction(async ({ trx }) => {
    for (const { joinTable, relations, remap = { source: true, target: true } } of relationData) {
      const sourceColumn = joinTable.joinColumn.name;
      const targetColumn = joinTable.inverseJoinColumn.name;

      const newRelations = relations
        .map((relation) => {
          const oldSourceId = String(relation[sourceColumn]);
          const oldTargetId = String(relation[targetColumn]);
          const newSourceId = remap.source ? idMapping[oldSourceId] : relation[sourceColumn];
          const newTargetId = remap.target ? idMapping[oldTargetId] : relation[targetColumn];

          // Any side being remapped must resolve to a new entry.
          if (newSourceId == null || newTargetId == null) return null;

          return {
            ...omit(relation, strapi.db.metadata.identifiers.ID_COLUMN),
            [sourceColumn]: newSourceId,
            [targetColumn]: newTargetId,
          };
        })
        .filter(Boolean) as Record<string, unknown>[];

      const pairKey = (r: Record<string, unknown>) =>
        `${String(r[sourceColumn])}:${String(r[targetColumn])}`;
      const seenPairs = new Set<string>();
      const deduped = newRelations.filter((r) => {
        const key = pairKey(r);
        if (seenPairs.has(key)) return false;
        seenPairs.add(key);
        return true;
      });

      if (deduped.length === 0) continue;

      // Relation writes may have already recreated the remapped pair. In that case restore
      // the saved join-row metadata (notably order columns) instead of inserting a duplicate.
      const newSourceIds = [...new Set(deduped.map((r) => String(r[sourceColumn])))];
      const existingRows = await selectRows(
        trx,
        sql`select ${column(sourceColumn)}, ${column(targetColumn)} from ${strapi.db.table(
          joinTable.name
        )} where ${isIn(sourceColumn, newSourceIds)}`
      );

      const existingSet = new Set(existingRows.map((r: Row) => pairKey(r)));
      const toUpdate = deduped.filter((r) => existingSet.has(pairKey(r)));
      const toInsert = deduped.filter((r) => !existingSet.has(pairKey(r)));

      for (const relation of toUpdate) {
        const sourceId = relation[sourceColumn];
        const targetId = relation[targetColumn];
        const dataToRestore = Object.fromEntries(
          [joinTable.orderColumnName, joinTable.inverseOrderColumnName]
            .filter((columnName): columnName is string => columnName != null)
            .filter((columnName) => columnName in relation)
            .map((columnName) => [columnName, relation[columnName]])
        );

        if (Object.keys(dataToRestore).length === 0) {
          continue;
        }

        await trx.execute(
          sql`update ${strapi.db.table(joinTable.name)} set ${assignments(
            dataToRestore
          )} where ${equals({ [sourceColumn]: sourceId, [targetColumn]: targetId })}`
        );
      }

      if (toInsert.length > 0) {
        await batchInsert(strapi.db, trx, joinTable.name, toInsert, batchSize);
      }
    }
  });
};

export { load, sync };
