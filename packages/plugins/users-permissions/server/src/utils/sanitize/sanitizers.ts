import _ from 'lodash';
import { traverseEntity } from '@strapi/utils';
import type { Core, UID } from '@strapi/types';
import { removeUserRelationFromRoleEntities } from './visitors';

const { curry, isObject } = _;

type TraverseOptions = Parameters<typeof traverseEntity>[1];
type Schema = TraverseOptions['schema'];
type GetModel = TraverseOptions['getModel'];
type Attribute = Schema['attributes'][string];
type Entity = Parameters<typeof traverseEntity>[2];

const isRecord = (value: unknown): value is Record<string, unknown> => isObject(value);

/**
 * Any truthy `__type` / `__component` counts as a uid, as in `traverseEntity`: the registry lookup
 * in `getModel` turns a non-string value (an array, an object with `toString`) into its key.
 */
const isUid = (value: unknown): boolean => Boolean(value) === true;

/** Resolve the schema of a nested value, or `undefined` when it has none (scalars, unknown morphs). */
const getTargetModel = (
  getModel: GetModel,
  attribute: Attribute,
  value: Record<string, unknown>
): Schema | undefined => {
  switch (attribute.type) {
    case 'relation':
      if (attribute.relation.toLowerCase().startsWith('morph')) {
        return isUid(value.__type) === true ? getModel(value.__type as string) : undefined;
      }
      return attribute.target === undefined ? undefined : getModel(attribute.target);
    case 'media':
      return getModel('plugin::upload.file');
    case 'component':
      return getModel(attribute.component);
    case 'dynamiczone':
      return isUid(value.__component) === true ? getModel(value.__component as string) : undefined;
    default:
      return undefined;
  }
};

/**
 * Probe the visitor itself, so this check never drifts from what it removes. The visitor reads
 * only `schema`, `key` and `attribute`; the root path stands in for the real one, and `value` is
 * read only on access, so a failing getter rejects in `traverseEntity` instead of throwing here.
 */
const removesRoleUsers = ({
  entity,
  schema,
  key,
  attribute,
  getModel,
}: {
  entity: Record<string, unknown>;
  schema: Schema;
  key: string;
  attribute: Attribute;
  getModel: GetModel;
}): boolean => {
  let removed = false;

  removeUserRelationFromRoleEntities(
    {
      data: entity,
      schema,
      key,
      get value() {
        return entity[key];
      },
      attribute,
      path: { raw: null, attribute: null },
      getModel,
    },
    {
      remove() {
        removed = true;
      },
      set() {},
    }
  );

  return removed;
};

/** Whether `entity`, or any entity nested in it, holds a role `users` relation the visitor removes. */
const hasRoleUsersRelation = (
  schema: Schema | undefined,
  entity: unknown,
  getModel: GetModel
): boolean => {
  if (isRecord(entity) === false || schema === undefined || schema === null) {
    return false;
  }

  for (const key of Object.keys(entity)) {
    const attribute = schema.attributes[key];

    if (attribute === undefined || attribute === null) {
      continue;
    }

    if (removesRoleUsers({ entity, schema, key, attribute, getModel }) === true) {
      return true;
    }

    const value = entity[key];
    const items = Array.isArray(value) ? value : [value];

    for (const item of items) {
      if (isRecord(item) === false) {
        continue;
      }

      const model = getTargetModel(getModel, attribute, item);

      if (hasRoleUsersRelation(model, item, getModel) === true) {
        return true;
      }
    }
  }

  return false;
};

/** Remove user relations on role entities, using the supplied instance to traverse relations. */
const sanitizeUserRelationFromRoleEntities = curry(
  (strapi: Core.Strapi, schema: Schema, entity: Entity) => {
    const getModel: GetModel = (uid) => strapi.getModel(uid as UID.Schema);

    // Most entities hold no role `users` relation: return them as they are instead of copying them.
    if (hasRoleUsersRelation(schema, entity, getModel) === false) {
      return Promise.resolve(entity);
    }

    return traverseEntity(removeUserRelationFromRoleEntities, { schema, getModel }, entity);
  }
);

/** Apply users-permissions output sanitizers without mutating the input entity. */
const defaultSanitizeOutput = sanitizeUserRelationFromRoleEntities;
export { sanitizeUserRelationFromRoleEntities, defaultSanitizeOutput };
