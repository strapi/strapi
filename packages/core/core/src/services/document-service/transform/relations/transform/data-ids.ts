import { curry } from 'lodash';

import type { UID } from '@strapi/types';
import { errors, relations } from '@strapi/utils';

import { ID, LongHandDocument, LongHandEntity } from '../utils/types';
import { IdMap } from '../../id-map';
import { getRelationTargetLocale } from '../utils/i18n';
import { getEntryIdTargetStatus, getRelationTargetStatus } from '../utils/dp';
import { mapRelation, toEntryId, traverseEntityRelations } from '../utils/map-relation';
import { normalizeXToOneRelationValue } from '../utils/xto-one';
import { getPositionTargetUid, getRelationTargetUid } from '../utils/target-uid';

const { isPolymorphic } = relations;

interface Options {
  uid: UID.Schema;
  locale?: string | null;
  status?: 'draft' | 'published';
  allowMissingId?: boolean; // Whether to ignore missing ids and not throw any error
}

/**
 * Get the entry ids of a document, in the given locale and statuses.
 */
const getDocumentIds = (
  idMap: IdMap,
  source: Options,
  target: {
    uid: UID.Schema;
    documentId: LongHandDocument['documentId'];
    locale?: string | null;
    statuses: Array<'draft' | 'published'>;
  }
) => {
  const ids: ID[] = [];

  // Find mapping between documentID -> id(s).
  // There are scenarios where a single documentID can map to multiple ids.
  // e.g when connecting Non DP -> DP and connecting to both the draft and publish version at the same time
  for (const status of target.statuses) {
    const entryId = idMap.get({
      uid: target.uid,
      documentId: target.documentId,
      locale: target.locale,
      status,
    });

    if (entryId) ids.push(entryId);
  }

  if (!ids.length && !source.allowMissingId) {
    throw new errors.ValidationError(
      `Document with id "${target.documentId}", locale "${target.locale}" not found`
    );
  }

  return ids;
};

/**
 * Get the entry ids for a given documentId.
 */
const getRelationIds = curry(
  (idMap: IdMap, source: Options, targetUid: UID.Schema, relation: LongHandDocument) => {
    // locale to connect to
    const targetLocale = getRelationTargetLocale(relation, {
      targetUid,
      sourceUid: source.uid,
      sourceLocale: source.locale,
    });

    // status(es) to connect to
    const targetStatus = getRelationTargetStatus(relation, {
      targetUid,
      sourceUid: source.uid,
      sourceStatus: source.status,
    });

    return getDocumentIds(idMap, source, {
      uid: targetUid,
      documentId: relation.documentId,
      locale: targetLocale,
      statuses: targetStatus,
    });
  }
);

/**
 * Get the entry ids for a given entry id, `null` to keep it.
 */
const getEntryIds = curry(
  (idMap: IdMap, source: Options, targetUid: UID.Schema, id: LongHandEntity['id']) => {
    const status = getEntryIdTargetStatus({
      targetUid,
      sourceUid: source.uid,
      sourceStatus: source.status,
    });

    const entryId = toEntryId(id);

    if (status === null || entryId === null) {
      return null;
    }

    // An unknown id is left for the entity validator to report
    const entry = idMap.getEntry({ uid: targetUid, id: entryId });
    if (!entry) {
      return null;
    }

    const ids = getDocumentIds(
      idMap,
      { ...source, allowMissingId: true },
      { uid: targetUid, documentId: entry.documentId, locale: entry.locale, statuses: [status] }
    );

    if (!ids.length && !source.allowMissingId) {
      throw new errors.ValidationError(`Entry with id "${entryId}" not found`);
    }

    return ids;
  }
);

const mapRelationEntryIds = (
  getIds: (targetUid: UID.Schema, id: ID) => ID[] | null,
  targetUid: UID.Schema,
  positionTargetUid: UID.Schema,
  relation: LongHandEntity & { position?: { before?: ID; after?: ID } },
  keepGivenEntry: boolean
) => {
  const ids = getIds(targetUid, relation.id);

  let position = relation.position;
  for (const key of ['before', 'after'] as const) {
    const adjacent = position?.[key];
    const adjacentIds = adjacent ? getIds(positionTargetUid, adjacent) : null;

    if (adjacentIds !== null) {
      position = { ...position, [key]: adjacentIds.at(0) };
    }
  }

  if (ids === null) {
    return position === relation.position ? relation : { ...relation, position };
  }

  const relations = ids.map((id) =>
    relation.position ? { ...relation, id, position } : { ...relation, id }
  );

  const givenId = toEntryId(relation.id) ?? relation.id;
  if (keepGivenEntry && !ids.some((id) => String(id) === String(givenId))) {
    return [...relations, relation];
  }

  return relations;
};

/**
 * Iterate over all relations and media of a data object and transform document ids to entity ids.
 */
const transformDataIdsVisitor = (idMap: IdMap, data: Record<string, any>, source: Options) => {
  return traverseEntityRelations(
    async ({ key, value, attribute }, { set }) => {
      if (!attribute) {
        return;
      }
      const isPolymorphicRelation = isPolymorphic(attribute);
      const getIds = getRelationIds(idMap, source);
      const getIdsOfEntry = getEntryIds(idMap, source);
      const getIdsOfEntryToDisconnect = getEntryIds(idMap, { ...source, allowMissingId: true });

      // Collapse a "relates to one" payload to a single entry first.
      const normalizedValue = normalizeXToOneRelationValue(attribute, value as any);

      // Transform the relation documentId to entity id
      const newRelation = await mapRelation((relation, operation) => {
        if (!relation || !relation.documentId) {
          if (typeof relation !== 'object' || relation === null) {
            return relation;
          }

          // An entry given by id has its __type checked too
          const targetUid = getRelationTargetUid(attribute, relation);

          if (relation.id == null) {
            return relation;
          }

          const positionTargetUid = getPositionTargetUid(attribute, targetUid, relation.position);

          const isDisconnect = operation === 'disconnect';

          return mapRelationEntryIds(
            isDisconnect ? getIdsOfEntryToDisconnect : getIdsOfEntry,
            targetUid,
            positionTargetUid,
            relation,
            isDisconnect
          );
        }

        // Find relational attributes, and return the document ids
        // if its a polymorphic relation we need to get it from the data itself
        const targetUid = getRelationTargetUid(attribute, relation);
        const ids: ID[] = getIds(targetUid, relation);

        // Handle positional arguments
        const position = { ...relation.position };

        const positionTargetUid = getPositionTargetUid(attribute, targetUid, relation.position);

        if (position.before) {
          const beforeRelation = { ...relation, ...position, documentId: position.before };
          const beforeIds: ID[] = getIds(positionTargetUid, beforeRelation);
          position.before = beforeIds.at(0);
        }

        if (position.after) {
          const afterRelation = { ...relation, ...position, documentId: position.after };
          position.after = getIds(positionTargetUid, afterRelation).at(0);
        }

        // Transform all ids to new relations
        return ids?.map((id) => {
          const newRelation = { id } as typeof relation;

          if (relation.position) {
            newRelation.position = position;
          }

          // Insert type if its a polymorphic relation
          if (isPolymorphicRelation) {
            newRelation.__type = targetUid;
          }

          return newRelation;
        });
      }, normalizedValue as any);

      set(key, newRelation as any);
    },
    {
      schema: strapi.getModel(source.uid),
      getModel: strapi.getModel.bind(strapi),
      includeMedia: true,
    },
    data
  );
};

export { transformDataIdsVisitor };
