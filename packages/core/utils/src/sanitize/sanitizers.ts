import { isEmpty, isPlainObject } from 'lodash';

import { pipe as pipeAsync } from '../async';
import { curry } from '../curry';
import traverseEntity from '../traverse-entity';
import { isScalarAttribute, constants } from '../content-types';
import { RAW_DATABASE_QUERY_KEYS } from '../content-api-constants';

import {
  traverseQueryFilters,
  traverseQuerySort,
  traverseQueryPopulate,
  traverseQueryFields,
  isOperatorMapSchema,
} from '../traverse';

import {
  removePassword,
  removePrivate,
  removeDynamicZones,
  removeMorphToRelations,
  expandWildcardPopulate,
} from './visitors';
import { isOperator } from '../operators';

import type { Model, Entry } from '../types';
import type { Parent } from '../traverse/factory';

interface Context {
  schema: Model;
  getModel: (model: string) => Model;
  parent?: Parent;
}

const { ID_ATTRIBUTE, DOC_ID_ATTRIBUTE } = constants;

const sanitizePasswords = (ctx: Context) => async (entity: Entry) => {
  if (!ctx.schema) {
    throw new Error('Missing schema in sanitizePasswords');
  }

  return traverseEntity(removePassword, ctx, entity);
};

const defaultSanitizeOutput = async (ctx: Context, entity: Entry) => {
  if (!ctx.schema) {
    throw new Error('Missing schema in defaultSanitizeOutput');
  }

  // Named parameters rather than a rest-spread: this runs once per key, per node, per
  // entity, and `(...args)` allocated a fresh array on every call.
  return traverseEntity(
    (visitorOptions, visitorUtils) => {
      removePassword(visitorOptions, visitorUtils);
      removePrivate(visitorOptions, visitorUtils);
    },
    ctx,
    entity
  );
};

const defaultSanitizeFilters = curry((ctx: Context, filters: unknown) => {
  if (!ctx.schema) {
    throw new Error('Missing schema in defaultSanitizeFilters');
  }

  return pipeAsync(
    // Remove keys that are not attributes or valid operators
    traverseQueryFilters(({ key, attribute, schema }, { remove }) => {
      const isAttribute = !!attribute;

      // ID is not an attribute per se, so we need to make
      // an extra check to ensure we're not checking it
      if ([ID_ATTRIBUTE, DOC_ID_ATTRIBUTE].includes(key) && !isOperatorMapSchema(schema)) {
        return;
      }

      if (!isAttribute && !isOperator(key)) {
        remove(key);
      }
    }, ctx),
    // Remove dynamic zones from filters
    traverseQueryFilters(removeDynamicZones, ctx),
    // Remove morpTo relations from filters
    traverseQueryFilters(removeMorphToRelations, ctx),
    // Remove passwords from filters
    traverseQueryFilters(removePassword, ctx),
    // Remove private from filters
    traverseQueryFilters(removePrivate, ctx),
    // Remove empty plain objects and empty arrays. Do not use lodash isObject+isEmpty: built-ins with no
    // enumerable keys (Date, RegExp, boxed primitives, etc.) are "empty" and would wrongly drop valid operands.
    traverseQueryFilters(({ key, value }, { remove }) => {
      const isEmptyPlainObject = isPlainObject(value) && isEmpty(value);
      const isEmptyArrayOperand = Array.isArray(value) && isEmpty(value);
      // An empty `$in` matches nothing and an empty `$notIn` matches everything.
      // Both are meaningful and must reach the query layer, otherwise the filter
      // is silently dropped and the query returns all records.
      if ((key === '$in' || key === '$notIn') && isEmptyArrayOperand) {
        return;
      }

      if (isEmptyPlainObject || isEmptyArrayOperand) {
        remove(key);
      }
    }, ctx)
  )(filters);
});

const defaultSanitizeSort = curry((ctx: Context, sort: unknown) => {
  if (!ctx.schema) {
    throw new Error('Missing schema in defaultSanitizeSort');
  }

  return pipeAsync(
    // Remove non attribute keys
    traverseQuerySort(({ key, attribute }, { remove }) => {
      // ID is not an attribute per se, so we need to make
      // an extra check to ensure we're not checking it
      if ([ID_ATTRIBUTE, DOC_ID_ATTRIBUTE].includes(key)) {
        return;
      }

      if (!attribute) {
        remove(key);
      }
    }, ctx),
    // Remove dynamic zones from sort
    traverseQuerySort(removeDynamicZones, ctx),
    // Remove morpTo relations from sort
    traverseQuerySort(removeMorphToRelations, ctx),
    // Remove private from sort
    traverseQuerySort(removePrivate, ctx),
    // Remove passwords from filters
    traverseQuerySort(removePassword, ctx),
    // Remove keys for empty non-scalar values
    traverseQuerySort(({ key, attribute, value }, { remove }) => {
      // ID is not an attribute per se, so we need to make
      // an extra check to ensure we're not removing it
      if ([ID_ATTRIBUTE, DOC_ID_ATTRIBUTE].includes(key)) {
        return;
      }

      if (!isScalarAttribute(attribute) && isEmpty(value)) {
        remove(key);
      }
    }, ctx)
  )(sort);
});

/**
 * A step that removes an entry from a fields list leaves `undefined` in its place, and the
 * fields traversal only reads a list made of strings. The gaps are dropped after every step, so
 * each step sees every entry the previous one kept.
 */
const removeNilFields = (value: unknown) =>
  Array.isArray(value) ? value.filter((field) => field != null) : value;

const defaultSanitizeFields = curry((ctx: Context, fields: unknown) => {
  if (!ctx.schema) {
    throw new Error('Missing schema in defaultSanitizeFields');
  }

  return pipeAsync(
    // Only keep scalar attributes
    traverseQueryFields(({ key, attribute }, { remove }) => {
      // ID is not an attribute per se, so we need to make
      // an extra check to ensure we're not checking it
      if ([ID_ATTRIBUTE, DOC_ID_ATTRIBUTE].includes(key)) {
        return;
      }

      if (attribute == null || !isScalarAttribute(attribute)) {
        remove(key);
      }
    }, ctx),
    removeNilFields,
    // Remove private fields
    traverseQueryFields(removePrivate, ctx),
    removeNilFields,
    // Remove password fields
    traverseQueryFields(removePassword, ctx),
    removeNilFields
  )(fields);
});

const defaultSanitizePopulate = curry((ctx: Context, populate: unknown) => {
  if (!ctx.schema) {
    throw new Error('Missing schema in defaultSanitizePopulate');
  }

  return pipeAsync(
    traverseQueryPopulate(expandWildcardPopulate, ctx),
    traverseQueryPopulate(
      async ({ key, value, schema, attribute, getModel, path }, { set, remove }) => {
        if (attribute) {
          return;
        }

        // Same rule as the root of the query: a nested populate is often passed to the database
        // as is when a caller spreads the sanitized query into `strapi.db.query`.
        if ((RAW_DATABASE_QUERY_KEYS as readonly string[]).includes(key)) {
          remove(key);
          return;
        }

        const parent = { key, path, schema, attribute } satisfies Parent;

        if (key === 'sort') {
          set(key, await defaultSanitizeSort({ schema, getModel, parent }, value));
        }

        if (key === 'filters') {
          set(key, await defaultSanitizeFilters({ schema, getModel, parent }, value));
        }

        if (key === 'fields') {
          set(key, await defaultSanitizeFields({ schema, getModel, parent }, value));
        }

        // A nested `populate` is not sanitized here. The populate traversal walks into it with
        // each visitor of this pipeline (the `isPopulateKeyword` handler in
        // traverse/query-populate.ts), also when the schema has an attribute named `populate`, so
        // sanitizing it here as well walked every nested level twice, and the work doubled with
        // each level of nesting.
      },
      ctx
    ),
    // Remove private fields
    traverseQueryPopulate(removePrivate, ctx)
  )(populate);
});

export {
  sanitizePasswords,
  defaultSanitizeOutput,
  defaultSanitizeFilters,
  defaultSanitizeSort,
  defaultSanitizeFields,
  defaultSanitizePopulate,
};
