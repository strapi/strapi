import { curry } from 'lodash';

import type { UID } from '@strapi/types';
import { relations } from '@strapi/utils';
import { IdMap } from '../../id-map';
import { getRelationTargetLocale } from '../utils/i18n';
import { getEntryIdTargetStatus, getRelationTargetStatus } from '../utils/dp';
import { isNumeric, mapRelation, traverseEntityRelations } from '../utils/map-relation';
import { normalizeXToOneRelationValue } from '../utils/xto-one';
import { LongHandDocument, LongHandEntity } from '../utils/types';
import { getRelationTargetUid } from '../utils/target-uid';

const { isPolymorphic } = relations;

interface Options {
  uid: UID.Schema;
  locale?: string | null;
  status?: 'draft' | 'published';
}

/**
 * Load a relation documentId into the idMap.
 */
const addRelationDocId = curry(
  (idMap: IdMap, source: Options, targetUid: UID.Schema, relation: LongHandDocument) => {
    const targetLocale = getRelationTargetLocale(relation, {
      targetUid,
      sourceUid: source.uid,
      sourceLocale: source.locale,
    });

    const targetStatus = getRelationTargetStatus(relation, {
      targetUid,
      sourceUid: source.uid,
      sourceStatus: source.status,
    });

    targetStatus.forEach((status) => {
      idMap.add({
        uid: targetUid,
        documentId: relation.documentId,
        locale: targetLocale,
        status,
      });
    });
  }
);

/**
 * Load a relation entry id into the idMap.
 */
const addRelationEntryId = curry(
  (idMap: IdMap, source: Options, targetUid: UID.Schema, id: LongHandEntity['id']) => {
    const status = getEntryIdTargetStatus({
      targetUid,
      sourceUid: source.uid,
      sourceStatus: source.status,
    });

    if (status === null || !isNumeric(id)) {
      return;
    }

    idMap.addEntry({ uid: targetUid, id, status });
  }
);

/**
 * Iterate over all relations and media of a data object and extract their document ids.
 * Those will later be transformed to entity ids.
 */
const extractDataIds = (idMap: IdMap, data: Record<string, any>, source: Options) => {
  return traverseEntityRelations(
    async ({ attribute, value }) => {
      if (!attribute) {
        return;
      }
      const isPolymorphicRelation = isPolymorphic(attribute);
      const addDocId = addRelationDocId(idMap, source);
      const addEntryId = addRelationEntryId(idMap, source);

      // Skip looking up entries we're about to discard.
      const normalizedValue = normalizeXToOneRelationValue(attribute, value as any);

      return await mapRelation((relation) => {
        const isGivenById = !!relation && !relation.documentId && relation.id != null;

        if (!relation || (!relation.documentId && !isGivenById)) {
          return relation;
        }

        // Regular relations will always target the same target
        // if its a polymorphic relation we need to get it from the data itself
        const targetUid = getRelationTargetUid(attribute, relation);

        if (isGivenById) {
          addEntryId(targetUid, relation.id);
        } else {
          addDocId(targetUid, relation);
        }

        // Handle positional arguments
        const position = relation.position;

        // The positional relation target uid can be different for polymorphic relations
        let positionTargetUid = targetUid;
        if (isPolymorphicRelation && position?.__type) {
          positionTargetUid = position.__type;
        }

        for (const adjacent of [position?.before, position?.after]) {
          if (!adjacent) {
            continue;
          }

          if (isGivenById) {
            addEntryId(positionTargetUid, adjacent);
          } else {
            addDocId(positionTargetUid, { ...relation, ...position, documentId: adjacent });
          }
        }

        return relation;
      }, normalizedValue as any);
    },
    {
      schema: strapi.getModel(source.uid),
      getModel: strapi.getModel.bind(strapi),
      includeMedia: true,
    },
    data
  );
};

export { extractDataIds };
