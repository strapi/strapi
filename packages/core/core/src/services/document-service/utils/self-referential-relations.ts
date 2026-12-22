import { castArray, keyBy, omit } from 'lodash';
import type { Data, UID } from '@strapi/types';
import type { Database, JoinTable } from '@strapi/database';

interface VersionEntry {
  id: Data.ID;
  locale: string;
}

type PopulatedEntry = VersionEntry & Record<string, unknown>;
type ComponentInstance = { id?: Data.ID; __component?: UID.Component } & Record<string, unknown>;

interface RelationData {
  joinTable: JoinTable;
  relations: Record<string, unknown>[];
  remap?: {
    source: boolean;
    target: boolean;
  };
  /**
   * Set when the source of the relations is a component instance of the copied entries
   */
  sourceComponent?: UID.Component;
}

interface SyncOptions {
  uid: UID.ContentType;
  /**
   * The populated data each target entry was created from
   */
  copiedEntries: PopulatedEntry[];
}

type TargetStatus = 'draft' | 'published';
type DatabaseQueryBuilder = ReturnType<Database['getConnection']>;
type DatabaseTransaction = Parameters<DatabaseQueryBuilder['transacting']>[0];

const entryKey = (entry: { document_id: unknown; locale: unknown }) =>
  `${String(entry.document_id)}:${String(entry.locale)}`;

const componentKey = (componentUid: UID.Component, id: unknown) => `${componentUid}:${String(id)}`;

/**
 * Calls `onComponent` for each component instance of `source`, nested ones included, with the
 * instance stored at the same place in `target`.
 */
const walkComponents = (
  schemaUid: UID.Schema,
  source: Record<string, unknown>,
  target: Record<string, unknown> | undefined,
  onComponent: (
    componentUid: UID.Component,
    sourceInstance: ComponentInstance,
    targetInstance?: ComponentInstance
  ) => void
) => {
  for (const [name, attribute] of Object.entries(strapi.getModel(schemaUid).attributes)) {
    if (attribute.type !== 'component' && attribute.type !== 'dynamiczone') {
      continue;
    }

    const sourceInstances = castArray(source[name] ?? []) as ComponentInstance[];
    const targetInstances = castArray(target?.[name] ?? []) as ComponentInstance[];

    sourceInstances.forEach((sourceInstance, index) => {
      const componentUid =
        attribute.type === 'component' ? attribute.component : sourceInstance?.__component;

      // A dynamic zone can still hold components of a type that is no longer registered
      if (!componentUid || sourceInstance?.id == null || !strapi.getModel(componentUid)) {
        return;
      }

      const candidate = targetInstances[index];
      const targetInstance =
        candidate && (attribute.type === 'component' || candidate.__component === componentUid)
          ? candidate
          : undefined;

      onComponent(componentUid, sourceInstance, targetInstance);
      walkComponents(componentUid, sourceInstance, targetInstance, onComponent);
    });
  }
};

const getComponentsPopulate = (uid: UID.Schema): Record<string, unknown> => {
  return Object.entries(strapi.getModel(uid).attributes).reduce(
    (acc: Record<string, unknown>, [name, attribute]) => {
      if (attribute.type === 'component') {
        acc[name] = { populate: getComponentsPopulate(attribute.component) };
      }

      if (attribute.type === 'dynamiczone') {
        acc[name] = {
          on: Object.fromEntries(
            attribute.components.map((componentUid) => [
              componentUid,
              { populate: getComponentsPopulate(componentUid) },
            ])
          ),
        };
      }

      return acc;
    },
    {}
  );
};

/**
 * Maps the component instances of the copied entries to the ones created for the target entries.
 * Publish and discard copy the components in order, so instances are matched by position.
 */
const getComponentIdMapping = async (
  uid: UID.ContentType,
  copiedEntries: PopulatedEntry[],
  targetEntries: VersionEntry[]
) => {
  const targets = await strapi.db.query(uid).findMany({
    where: { id: { $in: targetEntries.map((entry) => entry.id) } },
    populate: getComponentsPopulate(uid),
  });
  const targetsByLocale = keyBy(targets, 'locale');
  const mapping = new Map<string, Data.ID>();

  for (const copiedEntry of copiedEntries) {
    const target = targetsByLocale[copiedEntry.locale];

    if (!target) {
      continue;
    }

    walkComponents(uid, copiedEntry, target, (componentUid, sourceInstance, targetInstance) => {
      if (targetInstance?.id != null) {
        mapping.set(componentKey(componentUid, sourceInstance.id), targetInstance.id);
      }
    });
  }

  return mapping;
};

const getCounterparts = async (
  trx: DatabaseTransaction,
  tableName: string,
  idsToResolve: unknown[],
  status: TargetStatus
): Promise<Record<string, Data.ID>> => {
  const ids = [...new Set(idsToResolve.map((id) => String(id)))];

  if (ids.length === 0) {
    return {};
  }

  const drafts = await strapi.db
    .getConnection()
    .select('id', 'document_id', 'locale')
    .from(tableName)
    .whereIn('id', ids)
    .transacting(trx);

  if (drafts.length === 0) {
    return {};
  }

  const documentIds = [
    ...new Set(drafts.map((entry: { document_id: Data.ID }) => entry.document_id)),
  ];

  const counterpartsQuery = strapi.db
    .getConnection()
    .select('id', 'document_id', 'locale')
    .from(tableName)
    .whereIn('document_id', documentIds)
    .transacting(trx);

  const counterparts =
    status === 'published'
      ? await counterpartsQuery.whereNotNull('published_at')
      : await counterpartsQuery.whereNull('published_at');

  const counterpartByDocument = keyBy(counterparts, entryKey);

  return drafts.reduce(
    (
      acc: Record<string, Data.ID>,
      draft: { id: Data.ID; document_id: unknown; locale: unknown }
    ) => {
      const counterpart = counterpartByDocument[entryKey(draft)];

      if (counterpart) {
        acc[String(draft.id)] = counterpart.id;
      }

      return acc;
    },
    {}
  );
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
 * The same happens to a relation of the entry's own components (or dynamic zone components)
 * that targets the entry.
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
  sourceEntries: PopulatedEntry[],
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
      const selfRelations = await strapi.db
        .getConnection()
        .select('*')
        .from(joinTable.name)
        .whereIn(sourceColumnName, sourceIds)
        .whereIn(targetColumnName, sourceIds)
        .transacting(trx);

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
      const sourceDraftRelations = await strapi.db
        .getConnection()
        .select('*')
        .from(joinTable.name)
        .whereIn(sourceColumnName, sourceIds)
        .whereNotIn(targetColumnName, sourceIds)
        .transacting(trx);
      const targetDraftRelations = await strapi.db
        .getConnection()
        .select('*')
        .from(joinTable.name)
        .whereIn(targetColumnName, sourceIds)
        .whereNotIn(sourceColumnName, sourceIds)
        .transacting(trx);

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

    updates.push(...(await loadComponentRelations(trx, uid, sourceEntries, targetStatus)));
  });

  return updates;
};

/**
 * Loads the relations of the source entries' components that target the source entries
 * themselves (e.g. a `link` component of a page pointing to that page).
 *
 * All the relations of such an instance are kept, not only the ones to the source entries, so
 * that sync can restore the order of the whole list.
 */
const loadComponentRelations = async (
  trx: DatabaseTransaction,
  uid: UID.ContentType,
  sourceEntries: PopulatedEntry[],
  targetStatus: TargetStatus
): Promise<RelationData[]> => {
  const updates: RelationData[] = [];
  const sourceIds = new Set(sourceEntries.map((entry) => String(entry.id)));
  const instancesByComponent = new Map<UID.Component, string[]>();

  for (const entry of sourceEntries) {
    walkComponents(uid, entry, undefined, (componentUid, instance) => {
      const instanceIds = instancesByComponent.get(componentUid) ?? [];
      instanceIds.push(String(instance.id));
      instancesByComponent.set(componentUid, instanceIds);
    });
  }

  for (const [componentUid, instanceIds] of instancesByComponent) {
    const componentModel = strapi.db.metadata.get(componentUid);

    for (const attribute of Object.values(componentModel.attributes) as any) {
      if (
        attribute.type !== 'relation' ||
        attribute.target !== uid ||
        attribute.mappedBy ||
        !attribute.joinTable
      ) {
        continue;
      }

      const joinTable: JoinTable = attribute.joinTable;
      const { name: sourceColumnName } = joinTable.joinColumn;
      const { name: targetColumnName } = joinTable.inverseJoinColumn;

      const rows: Record<string, unknown>[] = await strapi.db
        .getConnection()
        .select('*')
        .from(joinTable.name)
        .whereIn(sourceColumnName, instanceIds)
        .transacting(trx);

      const isSelfRelation = (row: Record<string, unknown>) =>
        sourceIds.has(String(row[targetColumnName]));

      // Publish and discard copy the other instances as they are
      const linkedInstances = new Set(
        rows.filter(isSelfRelation).map((row) => String(row[sourceColumnName]))
      );

      if (linkedInstances.size === 0) {
        continue;
      }

      const instanceRows = rows.filter((row) => linkedInstances.has(String(row[sourceColumnName])));
      const selfRows = instanceRows.filter(isSelfRelation);
      const otherRows = instanceRows.filter((row) => !isSelfRelation(row));

      updates.push({
        joinTable,
        relations: selfRows,
        remap: { source: true, target: true },
        sourceComponent: componentUid,
      });

      const counterparts = await getCounterparts(
        trx,
        strapi.db.metadata.get(uid).tableName,
        otherRows.map((row) => row[targetColumnName]),
        targetStatus
      );

      const otherRelations = otherRows
        .filter((row) => counterparts[String(row[targetColumnName])] != null)
        .map((row) => ({
          ...row,
          [targetColumnName]: counterparts[String(row[targetColumnName])],
        }));

      if (otherRelations.length > 0) {
        updates.push({
          joinTable,
          relations: otherRelations,
          remap: { source: true, target: false },
          sourceComponent: componentUid,
        });
      }
    }
  }

  return updates;
};

/**
 * Syncs self-referential relations by remapping old entry IDs to new entry IDs
 * and inserting the remapped relations into the join table.
 */
const sync = async (
  sourceEntries: VersionEntry[],
  targetEntries: VersionEntry[],
  relationData: RelationData[],
  options?: SyncOptions
) => {
  if (relationData.length === 0) return;

  const componentIdMapping =
    options && relationData.some((data) => data.sourceComponent)
      ? await getComponentIdMapping(options.uid, options.copiedEntries, targetEntries)
      : new Map<string, Data.ID>();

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
    for (const {
      joinTable,
      relations,
      remap = { source: true, target: true },
      sourceComponent,
    } of relationData) {
      const sourceColumn = joinTable.joinColumn.name;
      const targetColumn = joinTable.inverseJoinColumn.name;

      const mapSourceId = (id: unknown) =>
        sourceComponent
          ? componentIdMapping.get(componentKey(sourceComponent, id))
          : idMapping[String(id)];

      const newRelations = relations
        .map((relation) => {
          const oldTargetId = String(relation[targetColumn]);
          // A side kept as is can still be one of the replaced versions, which are deleted
          const newSourceId = remap.source
            ? mapSourceId(relation[sourceColumn])
            : (idMapping[String(relation[sourceColumn])] ?? relation[sourceColumn]);
          const newTargetId = remap.target
            ? idMapping[oldTargetId]
            : (idMapping[oldTargetId] ?? relation[targetColumn]);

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
      const existingRows = await trx(joinTable.name)
        .whereIn(sourceColumn, newSourceIds)
        .select(sourceColumn, targetColumn);

      const existingSet = new Set(existingRows.map((r: Record<string, unknown>) => pairKey(r)));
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

        await trx(joinTable.name)
          .where({ [sourceColumn]: sourceId, [targetColumn]: targetId })
          .update(dataToRestore);
      }

      if (toInsert.length > 0) {
        await trx.batchInsert(joinTable.name, toInsert as any[], batchSize);
      }
    }
  });
};

export { getComponentsPopulate, load, sync };
export type { DatabaseTransaction };
