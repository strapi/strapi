/* eslint-disable @typescript-eslint/ban-ts-comment */
import { castArray, isPlainObject } from 'lodash';
import type { Knex } from 'knex';

import { isOperator, isOperatorOfType } from '@strapi/utils';
import * as types from '../../utils/types';
import { createField } from '../../fields';
import { toRecognisedBoolean } from '../../fields/boolean';
import { InvalidBooleanError, InvalidVectorError } from '../../errors';
import { KNEX_VECTOR_SEARCH } from '../../errors/invalid-vector';
import { createJoin } from './join';
import { toColumnName } from './transform';
import { escapeQuery } from './search';
import { drizzleToKnexRaw, isDrizzleSql, isKnexQuery } from '../../utils/knex';

import type { Ctx } from '../types';
import type { Attribute } from '../../types';

type WhereCtx = Ctx & { alias?: string; isGroupRoot?: boolean };

export const isRecord = (value: unknown): value is Record<string, unknown> => isPlainObject(value);

const castValue = (value: unknown, attribute: Attribute | null) => {
  if (!attribute) {
    return value;
  }

  if (types.isScalar(attribute.type) && !isKnexQuery(value) && !isDrizzleSql(value)) {
    const field = createField(attribute);

    return value === null ? null : field.toFilterValue(value);
  }

  return value;
};

/**
 * Reads a `$null` / `$notNull` operand with the values boolean filters accept. A truthiness
 * check read `'false'` or `'no'` as true, so `{ $null: 'false' }` matched the null rows.
 *
 * `null` and `undefined` keep the loose reading (false), as optional flags pass them.
 */
const toNullOperand = (value: unknown): boolean => {
  const recognised = toRecognisedBoolean(value);

  if (recognised === undefined) {
    throw new InvalidBooleanError();
  }

  if (recognised === null) {
    return false;
  }

  return recognised;
};

const processSingleAttributeWhere = (
  attribute: Attribute | null,
  where: unknown,
  operator = '$eq'
) => {
  if (!isRecord(where)) {
    if (isOperatorOfType('cast', operator)) {
      return castValue(where, attribute);
    }

    return where;
  }

  const filters: Record<string, unknown> = {};

  for (const key of Object.keys(where)) {
    const value = where[key];

    if (!isOperatorOfType('where', key)) {
      throw new Error(`Undefined attribute level operator ${key}`);
    }

    if (key === '$near') {
      throw new InvalidVectorError(KNEX_VECTOR_SEARCH);
    }

    filters[key] = processAttributeWhere(attribute, value, key);
  }

  return filters;
};

const processAttributeWhere = (attribute: Attribute | null, where: unknown, operator = '$eq') => {
  if (Array.isArray(where)) {
    return where.map((sub) => processSingleAttributeWhere(attribute, sub, operator));
  }

  return processSingleAttributeWhere(attribute, where, operator);
};

const processNested = (where: unknown, ctx: WhereCtx) => {
  if (!isRecord(where)) {
    return where;
  }

  return processWhere(where, ctx);
};

/**
 * Adds a condition to a processed where object. An object holds one value per key, so a condition
 * whose key is already taken, e.g. the `$not` of two relation filters, is added to `$and` instead
 * of replacing the first one.
 */
const addCondition = (filters: Record<string, unknown>, key: string, value: unknown) => {
  if (Object.prototype.hasOwnProperty.call(filters, key) === false) {
    filters[key] = value;
    return;
  }

  const conditions = key === '$and' && Array.isArray(value) ? value : [{ [key]: value }];
  const existingAnd = Array.isArray(filters.$and) ? filters.$and : [];

  filters.$and = [...existingAnd, ...conditions];
};

const processRelationWhere = (where: unknown, ctx: WhereCtx) => {
  const { qb, alias } = ctx;

  const idAlias = qb.aliasColumn('id', alias);
  if (!isRecord(where)) {
    return { [idAlias]: where };
  }

  const keys = Object.keys(where);
  const operatorKeys = keys.filter((key) => isOperator(key));

  if (operatorKeys.length > 0 && operatorKeys.length !== keys.length) {
    throw new Error(`Operator and non-operator keys cannot be mixed in a relation where clause`);
  }

  if (operatorKeys.length > 1) {
    throw new Error(
      `Only one operator key is allowed in a relation where clause, but found: ${operatorKeys}`
    );
  }

  if (operatorKeys.length === 1) {
    const operator = operatorKeys[0];

    // A group, or a $not holding a filter on the target's attributes (e.g. `{ $not: { name: 'x' } }`),
    // filters the related rows, not the relation id
    const operand = where[operator];
    const isNestedFilterNot =
      operator === '$not' &&
      isRecord(operand) &&
      Object.keys(operand).some((key) => isOperator(key) === false);

    if (isOperatorOfType('group', operator) || isNestedFilterNot) {
      return processWhere(where, ctx);
    }

    return { [idAlias]: { [operator]: processNested(operand, ctx) } };
  }

  return processWhere(where, ctx);
};

/**
 * Process where parameter
 */
function processWhere(where: Record<string, unknown>, ctx: WhereCtx): Record<string, unknown>;
function processWhere(where: Record<string, unknown>[], ctx: WhereCtx): Record<string, unknown>[];
function processWhere(
  where: Record<string, unknown> | Record<string, unknown>[],
  ctx: WhereCtx
): Record<string, unknown> | Record<string, unknown>[] {
  if (!Array.isArray(where) && !isRecord(where)) {
    throw new Error('Where must be an array or an object');
  }

  if (Array.isArray(where)) {
    return where.map((sub) => processWhere(sub, ctx));
  }

  const { db, uid, qb, alias } = ctx;
  const meta = db.metadata.get(uid);

  const filters: Record<string, unknown> = {};

  // for each key in where
  for (const key of Object.keys(where)) {
    const value = where[key];

    // if operator $and $or -> process recursively
    if (isOperatorOfType('group', key)) {
      if (!Array.isArray(value)) {
        throw new Error(`Operator ${key} must be an array`);
      }

      addCondition(
        filters,
        key,
        value.map((sub) => processNested(sub, ctx))
      );
      continue;
    }

    if (key === '$not') {
      addCondition(filters, key, processNested(value, ctx));
      continue;
    }

    if (isOperatorOfType('where', key)) {
      throw new Error(
        `Only $and, $or and $not can only be used as root level operators. Found ${key}.`
      );
    }

    const attribute = meta.attributes[key];

    if (!attribute) {
      addCondition(filters, qb.aliasColumn(key, alias), processAttributeWhere(null, value));
      continue;
    }

    if (types.isRelation(attribute.type) && 'target' in attribute) {
      // attribute
      const subAlias = createJoin(ctx, {
        alias: alias || qb.alias,
        attributeName: key,
        attribute,
      });

      const nestedWhere = processRelationWhere(value, {
        db,
        qb,
        alias: subAlias,
        uid: attribute.target,
      });

      for (const [nestedKey, nestedValue] of Object.entries(nestedWhere)) {
        addCondition(filters, nestedKey, nestedValue);
      }

      continue;
    }

    if (types.isScalar(attribute.type)) {
      const columnName = toColumnName(meta, key);
      const aliasedColumnName = qb.aliasColumn(columnName, alias);

      addCondition(filters, aliasedColumnName, processAttributeWhere(attribute, value));

      continue;
    }

    throw new Error(`You cannot filter on ${attribute.type} types`);
  }

  return filters;
}

type Operator =
  | '$eq'
  | '$ne'
  | '$nei'
  | '$in'
  | '$notIn'
  | '$lt'
  | '$lte'
  | '$gt'
  | '$gte'
  | '$between'
  | '$contains'
  | '$notContains'
  | '$containsi'
  | '$notContainsi'
  | '$startsWith'
  | '$endsWith'
  | '$null'
  | '$notNull'
  | '$not'
  | '$eqi'
  | '$startsWithi'
  | '$endsWithi'
  | '$jsonSupersetOf';

/** The value of `$in` / `$notIn`: a list, or a Knex or Drizzle subquery */
const toInValue = (qb: Knex.QueryBuilder, value: unknown) => {
  if (isKnexQuery(value)) {
    return value;
  }
  if (isDrizzleSql(value)) {
    const raw = drizzleToKnexRaw((qb as unknown as { client: Knex.Client }).client, value);
    // Knex wraps a builder in parentheses, not a raw
    return (qb as unknown as { client: Knex.Client }).client.raw('(?)', [raw]);
  }
  return [...castArray(value)];
};

// TODO: add type casting per operator at some point
const applyOperator = (
  qb: Knex.QueryBuilder,
  column: any,
  operator: Operator,
  value: any
): Knex.QueryBuilder | undefined => {
  if (Array.isArray(value) && !isOperatorOfType('array', operator)) {
    return qb.where((subQB) => {
      value.forEach((subValue) =>
        subQB.orWhere((innerQB) => {
          applyOperator(innerQB, column, operator, subValue);
        })
      );
    });
  }

  switch (operator) {
    case '$not': {
      qb.whereNot((qb) => applyWhereToColumn(qb, column, value));
      break;
    }

    case '$in': {
      // @ts-ignore
      // TODO: fix in v5
      qb.whereIn(column, toInValue(qb, value));
      break;
    }

    case '$notIn': {
      // @ts-ignore
      // TODO: fix in v5
      qb.whereNotIn(column, toInValue(qb, value));
      break;
    }

    case '$eq': {
      if (value === null) {
        qb.whereNull(column);
        break;
      }

      qb.where(column, value);
      break;
    }

    case '$eqi': {
      if (value === null) {
        qb.whereNull(column);
        break;
      }
      qb.whereRaw(`${fieldLowerFn(qb)} = LOWER(?)`, [column, `${value}`]);
      break;
    }
    case '$ne': {
      if (value === null) {
        qb.whereNotNull(column);
        break;
      }

      qb.where(column, '<>', value);
      break;
    }
    case '$nei': {
      if (value === null) {
        qb.whereNotNull(column);
        break;
      }
      qb.whereRaw(`${fieldLowerFn(qb)} <> LOWER(?)`, [column, `${value}`]);
      break;
    }
    case '$gt': {
      qb.where(column, '>', value);
      break;
    }
    case '$gte': {
      qb.where(column, '>=', value);
      break;
    }
    case '$lt': {
      qb.where(column, '<', value);
      break;
    }
    case '$lte': {
      qb.where(column, '<=', value);
      break;
    }
    case '$null': {
      if (toNullOperand(value) === true) {
        qb.whereNull(column);
      } else {
        qb.whereNotNull(column);
      }
      break;
    }
    case '$notNull': {
      if (toNullOperand(value) === true) {
        qb.whereNotNull(column);
      } else {
        qb.whereNull(column);
      }
      break;
    }
    case '$between': {
      qb.whereBetween(column, value);
      break;
    }
    case '$startsWith': {
      qb.whereRaw(`?? LIKE ?${likeEscapeClause(qb)}`, [column, `${escapeLike(value)}%`]);
      break;
    }
    case '$startsWithi': {
      qb.whereRaw(`${fieldLowerFn(qb)} LIKE LOWER(?)${likeEscapeClause(qb)}`, [
        column,
        `${escapeLike(value)}%`,
      ]);
      break;
    }
    case '$endsWith': {
      qb.whereRaw(`?? LIKE ?${likeEscapeClause(qb)}`, [column, `%${escapeLike(value)}`]);
      break;
    }
    case '$endsWithi': {
      qb.whereRaw(`${fieldLowerFn(qb)} LIKE LOWER(?)${likeEscapeClause(qb)}`, [
        column,
        `%${escapeLike(value)}`,
      ]);
      break;
    }
    case '$contains': {
      qb.whereRaw(`?? LIKE ?${likeEscapeClause(qb)}`, [column, `%${escapeLike(value)}%`]);
      break;
    }

    case '$notContains': {
      qb.whereRaw(`?? NOT LIKE ?${likeEscapeClause(qb)}`, [column, `%${escapeLike(value)}%`]);
      break;
    }

    case '$containsi': {
      qb.whereRaw(`${fieldLowerFn(qb)} LIKE LOWER(?)${likeEscapeClause(qb)}`, [
        column,
        `%${escapeLike(value)}%`,
      ]);
      break;
    }

    case '$notContainsi': {
      qb.whereRaw(`${fieldLowerFn(qb)} NOT LIKE LOWER(?)${likeEscapeClause(qb)}`, [
        column,
        `%${escapeLike(value)}%`,
      ]);
      break;
    }

    // Experimental, only for internal use
    // Only on MySQL, PostgreSQL and CockroachDB.
    // https://knexjs.org/guide/query-builder.html#wherejsonsupersetof
    case '$jsonSupersetOf': {
      qb.whereJsonSupersetOf(column, value);
      break;
    }

    // TODO: Add more JSON operators: whereJsonObject, whereJsonPath, whereJsonSubsetOf

    // TODO: relational operators every/some/exists/size ...

    default: {
      throw new Error(`Undefined attribute level operator ${operator}`);
    }
  }
};

const applyWhereToColumn = (
  qb: Knex.QueryBuilder,
  column: string,
  columnWhere: Record<Operator, unknown> | Array<Record<Operator, unknown>>
) => {
  if (!isRecord(columnWhere)) {
    if (Array.isArray(columnWhere)) {
      return qb.whereIn(column, columnWhere);
    }

    return qb.where(column, columnWhere);
  }

  const keys = Object.keys(columnWhere) as Operator[];

  keys.forEach((operator) => {
    const value = columnWhere[operator];

    applyOperator(qb, column, operator, value);
  });
};

type Where =
  | {
      $and?: Where[];
      $or?: Where[];
      $not?: Where;
      [key: string]: any;
    }
  | Array<Where>;

const applyWhere = (qb: Knex.QueryBuilder, where: Where): Knex.QueryBuilder | undefined => {
  if (!Array.isArray(where) && !isRecord(where)) {
    throw new Error('Where must be an array or an object');
  }

  if (Array.isArray(where)) {
    return qb.where((subQB: Knex.QueryBuilder) =>
      where.forEach((subWhere) => applyWhere(subQB, subWhere))
    );
  }

  Object.keys(where).forEach((key) => {
    if (key === '$and') {
      const value = where[key] ?? [];

      return qb.where((subQB: Knex.QueryBuilder) => {
        value.forEach((v) => applyWhere(subQB, v));
      });
    }

    if (key === '$or') {
      const value = where[key] ?? [];

      return qb.where((subQB: Knex.QueryBuilder) => {
        value.forEach((v) => subQB.orWhere((inner) => applyWhere(inner, v)));
      });
    }

    if (key === '$not') {
      const value = where[key] ?? {};

      return qb.whereNot((qb) => applyWhere(qb, value));
    }

    applyWhereToColumn(qb, key, where[key]);
  });
};

const fieldLowerFn = (qb: Knex.QueryBuilder) => {
  // Postgres requires string to be passed
  if (qb.client.dialect === 'postgresql') {
    return 'LOWER(CAST(?? AS VARCHAR))';
  }

  return 'LOWER(??)';
};

// SQL LIKE wildcards (and the backslash escape character itself) that must be
// escaped so a user-supplied value is matched literally instead of as a pattern.
const LIKE_SPECIAL_CHARS = '%_\\';

const escapeLike = (value: unknown) => escapeQuery(`${value}`, LIKE_SPECIAL_CHARS);

// SQLite has no default LIKE escape character and requires an explicit clause.
// PostgreSQL and MySQL both default to backslash, matching helpers/search.ts.
const likeEscapeClause = (qb: Knex.QueryBuilder) =>
  qb.client.dialect === 'sqlite3' ? " ESCAPE '\\'" : '';

/**
 * Prefix unaliased root column keys with `alias` (e.g. `published_at` → `t0.published_at`).
 * Used for update/delete subqueries that join other tables sharing column names.
 * Group operators are walked; already-qualified keys (`t1.title`) and operator keys are left as-is.
 */
function qualifyRootColumns(where: Record<string, unknown>, alias: string): Record<string, unknown>;
function qualifyRootColumns(
  where: Record<string, unknown>[],
  alias: string
): Record<string, unknown>[];
function qualifyRootColumns(
  where: Record<string, unknown> | Record<string, unknown>[],
  alias: string
): Record<string, unknown> | Record<string, unknown>[] {
  if (Array.isArray(where)) {
    return where.map((sub) => qualifyRootColumns(sub, alias));
  }

  const result: Record<string, unknown> = {};

  for (const key of Object.keys(where)) {
    const value = where[key];

    if (isOperatorOfType('group', key)) {
      if (Array.isArray(value)) {
        result[key] = value.map((sub) => (isRecord(sub) ? qualifyRootColumns(sub, alias) : sub));
      } else {
        result[key] = value;
      }
      continue;
    }

    if (key === '$not' && isRecord(value)) {
      result[key] = qualifyRootColumns(value, alias);
      continue;
    }

    const qualifiedKey = key.includes('.') || isOperator(key) ? key : `${alias}.${key}`;
    result[qualifiedKey] = value;
  }

  return result;
}

export { applyWhere, processWhere, qualifyRootColumns };
