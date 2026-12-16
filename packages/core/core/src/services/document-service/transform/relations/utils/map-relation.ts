/* eslint-disable node/no-callback-literal */
import { curry, isObject } from 'lodash';

import { traverseEntity, async } from '@strapi/utils';

import { Relation } from './types';

type RelationOperation = 'set' | 'connect' | 'disconnect';

/**
 * Whether a shorthand relation value is a numeric entry id (as opposed to a documentId).
 *
 * A string only counts as numeric when it is made of digits *entirely*. `parseInt` must not be
 * used here: it stops at the first non-digit character, so a documentId that happens to start
 * with a digit (e.g. `'3d52c864df72fcc68ab62ebe'` -> `3`) would be misclassified as an id.
 */
const isNumeric = (value: any): value is number => {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return /^\d+$/.test(value);
  return false; // Arrays (e.g. [1, 'docId']), objects, etc.
};

// Largest value of a 32-bit signed integer id column (PostgreSQL `serial`)
const MAX_ENTRY_ID = 2147483647;

/**
 * The entry id a relation is given by, `null` when no id column can hold it.
 */
const toEntryId = (value: unknown): number | null => {
  if (!isNumeric(value)) return null;

  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= MAX_ENTRY_ID ? id : null;
};

const toArray = (value: any) => {
  // Keep value as it is if it's a nullish value
  if (value == null) return value;
  if (Array.isArray(value)) return value;

  return [value];
};

/**
 * There are multiple ways to create Strapi relations.
 * This is a utility to traverse and transform relation data
 *
 *
 * For consistency and ease of use, the response will always be an object with the following shape:
 * { set: [{...}], connect: [{...}], disconnect: [{...}] }
 *
 * @example
 * transformRelationData({
 *  onLongHand: (relation) => {
 *    // Change the id of the relation
 *    return { id: 'other' };
 *  },
 * }, relation)
 */
const mapRelation = async (
  callback: (relation: any, operation?: RelationOperation) => any,
  rel: Relation,
  isRecursive = false,
  operation?: RelationOperation
): Promise<Relation> => {
  let relation: Relation = rel;

  const wrapInSet = (value: any) => {
    // Ignore wrapping if it's a recursive call
    if (isRecursive) {
      return value;
    }
    return { set: toArray(value) };
  };

  // undefined | null
  if (relation == null) {
    return callback(relation, operation);
  }

  // LongHand[] | ShortHand[]
  if (Array.isArray(relation)) {
    return async
      .map(relation, (r: Relation) => mapRelation(callback, r, true, operation))
      .then((result: any) => result.flat().filter(Boolean))
      .then(wrapInSet);
  }

  // LongHand
  if (isObject(relation)) {
    // { id: 1 } || { documentId: 1 }
    if ('id' in relation || 'documentId' in relation) {
      const result = await callback(relation, operation);
      return wrapInSet(result);
    }

    // If not connecting anything, return default visitor
    if (!relation.set && !relation.disconnect && !relation.connect) {
      return callback(relation, operation);
    }

    // { set }
    if (relation.set) {
      const set: any = await mapRelation(callback, relation.set, true, 'set');
      relation = { ...relation, set: toArray(set) };
    }

    // { disconnect}
    if (relation.disconnect) {
      const disconnect: any = await mapRelation(callback, relation.disconnect, true, 'disconnect');
      relation = { ...relation, disconnect: toArray(disconnect) };
    }

    // { connect }
    if (relation.connect) {
      // Transform the relation to connect
      const connect: any = await mapRelation(callback, relation.connect, true, 'connect');
      relation = { ...relation, connect: toArray(connect) };
    }

    return relation;
  }

  // ShortHand
  if (isNumeric(relation)) {
    const result = await callback({ id: relation }, operation);
    return wrapInSet(result);
  }

  if (typeof relation === 'string') {
    const result = await callback({ documentId: relation }, operation);
    return wrapInSet(result);
  }

  // Anything else
  return callback(relation, operation);
};

type TraverseEntity = Parameters<typeof traverseEntity>;
type TraverseEntityRelationsOptions = TraverseEntity[1] & { includeMedia?: boolean };

/**
 * Utility function, same as `traverseEntity` but only for relations and, when requested, media.
 */
const traverseEntityRelations = async (
  visitor: TraverseEntity[0],
  options: TraverseEntityRelationsOptions,
  data: TraverseEntity[2]
) => {
  const { includeMedia = false, ...traverseOptions } = options;

  return await traverseEntity(
    async (options, utils) => {
      const { attribute } = options;

      if (!attribute) {
        return;
      }

      if (attribute.type !== 'relation' && !(includeMedia && attribute.type === 'media')) {
        return;
      }

      if (attribute.type === 'relation') {
        // TODO: Handle join columns
        if (attribute.useJoinTable === false) {
          return;
        }

        // morphToOne uses morphColumn (inline columns on the entity), handled directly in processData
        if (attribute.relation === 'morphToOne') {
          return;
        }
      }

      return visitor(options, utils);
    },
    traverseOptions,
    data
  );
};

const mapRelationCurried = curry(mapRelation);
const traverseEntityRelationsCurried = curry(traverseEntityRelations);

export {
  isNumeric,
  toEntryId,
  mapRelationCurried as mapRelation,
  traverseEntityRelationsCurried as traverseEntityRelations,
};
