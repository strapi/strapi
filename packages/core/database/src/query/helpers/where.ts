import { castArray, isPlainObject } from 'lodash';
import { sql, type SQL } from 'drizzle-orm';

import { isOperator, isOperatorOfType } from '@strapi/utils';
import * as types from '../../utils/types';
import { createField } from '../../fields';
import { toRecognisedBoolean } from '../../fields/boolean';
import { InvalidBooleanError } from '../../errors';
import { createJoin } from './join';
import { toColumnName } from './transform';
import { escapeQuery } from './search';
import { isSQLQuery } from '../../utils/sql';
import { and, columnRef, not, or, toOperand, type ClientName } from '../sql-builder';

import type { Ctx } from '../types';
import { assertDimensions, toNearOperand, vectorDistance } from './vector';
import type { Attribute } from '../../types';

type WhereCtx = Ctx & { alias?: string; isGroupRoot?: boolean };

export const isRecord = (value: unknown): value is Record<string, unknown> => isPlainObject(value);

const castValue = (value: unknown, attribute: Attribute | null) => {
  if (!attribute) {
    return value;
  }

  if (types.isScalar(attribute.type) && !isSQLQuery(value)) {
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

    if (key === '$near' && attribute?.type === 'vector') {
      const near = toNearOperand(value);
      assertDimensions(near.vector, attribute.dimensions, operator);
      filters[key] = near;
      continue;
    }

    if (!isOperatorOfType('where', key)) {
      throw new Error(`Undefined attribute level operator ${key}`);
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
  | '$jsonSupersetOf'
  | '$near';

interface BuildCtx {
  client: ClientName;
}

const column = (name: string) => columnRef(name);

/** A `LOWER()` of the column. Postgres needs text: the column can be a number or a uuid */
const lowerColumn = (name: string, ctx: BuildCtx) =>
  ctx.client === 'postgres'
    ? sql`LOWER(CAST(${column(name)} AS VARCHAR))`
    : sql`LOWER(${column(name)})`;

// SQLite has no default LIKE escape character and requires an explicit clause.
// PostgreSQL and MySQL both default to backslash, matching helpers/search.ts.
const likeEscapeClause = (ctx: BuildCtx) =>
  ctx.client === 'sqlite' ? sql.raw(` ESCAPE '\\'`) : sql``;

const like = (
  name: string,
  pattern: string,
  ctx: BuildCtx,
  { negate = false, insensitive = false } = {}
) => {
  const target = insensitive ? lowerColumn(name, ctx) : column(name);
  const value = insensitive ? sql`LOWER(${sql.param(pattern)})` : sql`${sql.param(pattern)}`;
  const operator = negate ? sql.raw('NOT LIKE') : sql.raw('LIKE');
  return sql`${target} ${operator} ${value}${likeEscapeClause(ctx)}`;
};

const inList = (name: string, value: unknown, negate: boolean): SQL => {
  const operator = sql.raw(negate ? 'not in' : 'in');

  if (isSQLQuery(value)) {
    return sql`${column(name)} ${operator} ${toOperand(value)}`;
  }

  const list = [...castArray(value)];
  if (list.length === 0) {
    // nothing is in an empty list
    return negate ? sql`1 = 1` : sql`1 = 0`;
  }

  return sql`${column(name)} ${operator} (${sql.join(list.map(toOperand), sql`, `)})`;
};

// TODO: add type casting per operator at some point
const buildOperator = (
  name: string,
  operator: Operator,
  value: any,
  ctx: BuildCtx
): SQL | undefined => {
  if (Array.isArray(value) && !isOperatorOfType('array', operator)) {
    return or(value.map((subValue) => buildOperator(name, operator, subValue, ctx)));
  }

  switch (operator) {
    case '$not': {
      return not(buildColumnWhere(name, value, ctx));
    }

    case '$in': {
      return inList(name, value, false);
    }

    case '$notIn': {
      return inList(name, value, true);
    }

    case '$eq': {
      if (value === null) {
        return sql`${column(name)} is null`;
      }

      return sql`${column(name)} = ${toOperand(value)}`;
    }

    case '$eqi': {
      if (value === null) {
        return sql`${column(name)} is null`;
      }
      return sql`${lowerColumn(name, ctx)} = LOWER(${sql.param(`${value}`)})`;
    }
    case '$ne': {
      if (value === null) {
        return sql`${column(name)} is not null`;
      }

      return sql`${column(name)} <> ${toOperand(value)}`;
    }
    case '$nei': {
      if (value === null) {
        return sql`${column(name)} is not null`;
      }
      return sql`${lowerColumn(name, ctx)} <> LOWER(${sql.param(`${value}`)})`;
    }
    case '$gt': {
      return sql`${column(name)} > ${toOperand(value)}`;
    }
    case '$gte': {
      return sql`${column(name)} >= ${toOperand(value)}`;
    }
    case '$lt': {
      return sql`${column(name)} < ${toOperand(value)}`;
    }
    case '$lte': {
      return sql`${column(name)} <= ${toOperand(value)}`;
    }
    case '$null': {
      return toNullOperand(value) === true
        ? sql`${column(name)} is null`
        : sql`${column(name)} is not null`;
    }
    case '$notNull': {
      return toNullOperand(value) === true
        ? sql`${column(name)} is not null`
        : sql`${column(name)} is null`;
    }
    case '$between': {
      if (!Array.isArray(value) || value.length !== 2) {
        throw new Error('You must specify 2 values in an array for $between');
      }
      return sql`${column(name)} between ${toOperand(value[0])} and ${toOperand(value[1])}`;
    }
    case '$startsWith': {
      return like(name, `${escapeLike(value)}%`, ctx);
    }
    case '$startsWithi': {
      return like(name, `${escapeLike(value)}%`, ctx, { insensitive: true });
    }
    case '$endsWith': {
      return like(name, `%${escapeLike(value)}`, ctx);
    }
    case '$endsWithi': {
      return like(name, `%${escapeLike(value)}`, ctx, { insensitive: true });
    }
    case '$contains': {
      return like(name, `%${escapeLike(value)}%`, ctx);
    }

    case '$notContains': {
      return like(name, `%${escapeLike(value)}%`, ctx, { negate: true });
    }

    case '$containsi': {
      return like(name, `%${escapeLike(value)}%`, ctx, { insensitive: true });
    }

    case '$notContainsi': {
      return like(name, `%${escapeLike(value)}%`, ctx, { negate: true, insensitive: true });
    }

    // Experimental, only for internal use
    // Only on MySQL and PostgreSQL.
    case '$jsonSupersetOf': {
      const json = JSON.stringify(value);
      if (ctx.client === 'postgres') {
        return sql`${column(name)} @> ${sql.param(json)}::jsonb`;
      }
      if (ctx.client === 'mysql') {
        return sql`json_contains(${column(name)}, ${sql.param(json)})`;
      }
      throw new Error('$jsonSupersetOf is not supported on this database');
    }

    case '$near': {
      const { vector, metric, distance } = toNearOperand(value);
      return sql`${vectorDistance(ctx.client, column(name), vector, metric)} <= ${distance}`;
    }

    default: {
      throw new Error(`Undefined attribute level operator ${operator}`);
    }
  }
};

const buildColumnWhere = (name: string, columnWhere: unknown, ctx: BuildCtx): SQL | undefined => {
  if (!isRecord(columnWhere)) {
    if (Array.isArray(columnWhere)) {
      return inList(name, columnWhere, false);
    }

    if (columnWhere === null) {
      return sql`${column(name)} is null`;
    }

    return sql`${column(name)} = ${toOperand(columnWhere)}`;
  }

  const keys = Object.keys(columnWhere) as Operator[];

  return and(keys.map((operator) => buildOperator(name, operator, columnWhere[operator], ctx)));
};

type Where =
  | {
      $and?: Where[];
      $or?: Where[];
      $not?: Where;
      [key: string]: any;
    }
  | Array<Where>;

/**
 * Compiles a processed where object (column keys, operator values) to a SQL condition.
 * Returns undefined when it has no condition.
 */
const buildWhere = (where: Where, ctx: BuildCtx): SQL | undefined => {
  if (!Array.isArray(where) && !isRecord(where)) {
    throw new Error('Where must be an array or an object');
  }

  if (Array.isArray(where)) {
    return and(where.map((subWhere) => buildWhere(subWhere, ctx)));
  }

  return and(
    Object.keys(where).map((key) => {
      if (key === '$and') {
        const value = where[key] ?? [];
        return and(value.map((v) => buildWhere(v, ctx)));
      }

      if (key === '$or') {
        const value = where[key] ?? [];
        return or(value.map((v) => buildWhere(v, ctx)));
      }

      if (key === '$not') {
        const value = where[key] ?? {};
        return not(buildWhere(value, ctx));
      }

      return buildColumnWhere(key, where[key], ctx);
    })
  );
};

// SQL LIKE wildcards (and the backslash escape character itself) that must be
// escaped so a user-supplied value is matched literally instead of as a pattern.
const LIKE_SPECIAL_CHARS = '%_\\';

const escapeLike = (value: unknown) => escapeQuery(`${value}`, LIKE_SPECIAL_CHARS);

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

export { buildWhere, processWhere, qualifyRootColumns };
