/**
 * Converts Strapi `where` params into a Drizzle relational query (RQB v2) filter.
 *
 * - Attribute names become column names, and values are cast by the attribute's field
 *   (`toFilterValue`), as the Knex query builder did.
 * - Relation filters become RQB relation filters, which Drizzle runs as `EXISTS` subqueries.
 *   A relation through a join table filters the join rows, then the target behind them.
 * - LIKE-based and case-insensitive operators are written as raw SQL, to keep the exact
 *   `LOWER(...)` and `ESCAPE` behaviour of the Knex implementation on every dialect.
 */
import { sql, type SQL } from 'drizzle-orm';
import { castArray, isPlainObject } from 'lodash';
import { isOperator, isOperatorOfType } from '@strapi/utils';

import * as types from '../../utils/types';
import { createField } from '../../fields';
import { toRecognisedBoolean } from '../../fields/boolean';
import { InvalidBooleanError } from '../../errors';
import { escapeQuery } from '../../query/helpers/search';
import { joinTargetKey, relationKey } from '../relations';
import { assertDimensions, toNearOperand, vectorDistance } from './vector';

import type { Meta, Metadata } from '../../metadata';
import type { Attribute } from '../../types';
import type { OrmDialect } from '../tables';

export type RqbFilter = Record<string, unknown>;

interface WhereContext {
  metadata: Metadata;
  dialect: OrmDialect;
  /** Query scopes of the models a relation filter reaches */
  scope?: (uid: string, type: 'select') => unknown[];
}

/** A Drizzle query or SQL used as a value: a subquery (`order: qb.max('order').getKnexQuery()`) */
const isSqlWrapper = (value: unknown): boolean =>
  value != null && typeof (value as { getSQL?: unknown }).getSQL === 'function';

/** A Knex query builder or raw, as callers written for the Knex engine pass in filters */
const isKnexQuery = (value: unknown): value is { toSQL(): { sql: string; bindings: unknown[] } } =>
  value != null &&
  typeof value === 'object' &&
  typeof (value as { toSQL?: unknown }).toSQL === 'function' &&
  !isSqlWrapper(value);

/**
 * Compiles a Knex query into Drizzle SQL. Knex is deprecated on the Drizzle engine, but a Knex
 * subquery in a filter (`{ id: { $in: knex('t').select('id') } }`) still runs, on Drizzle.
 */
const knexToSql = (query: { toSQL(): { sql: string; bindings: readonly unknown[] } }): SQL => {
  const { sql: text, bindings } = query.toSQL();
  const parts = text.split('?');

  if (parts.length - 1 !== bindings.length) {
    throw new Error('Cannot run a Knex query with literal question marks on the Drizzle engine');
  }

  const chunks: SQL[] = [];
  parts.forEach((part, index) => {
    chunks.push(sql.raw(part));
    if (index < bindings.length) {
      chunks.push(sql`${bindings[index]}`);
    }
  });

  return sql`(${sql.join(chunks)})`;
};

/** A subquery value (Knex or Drizzle) as Drizzle SQL, or undefined for a plain value */
const toSubquery = (value: unknown): SQL | undefined => {
  if (isKnexQuery(value)) {
    return knexToSql(value);
  }
  if (isSqlWrapper(value)) {
    return sql`(${value as SQL})`;
  }
  return undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  isPlainObject(value) && !isSqlWrapper(value) && !isKnexQuery(value);

/** The operand of a JSON operator, as the Knex query builder sends it */
const jsonOperand = (value: unknown): string => {
  if (typeof value !== 'string') {
    return JSON.stringify(value);
  }
  try {
    return JSON.stringify(JSON.parse(value.replace(/\n|\t/g, '')));
  } catch {
    return value;
  }
};

const LIKE_SPECIAL_CHARS = '%_\\';
const escapeLike = (value: unknown) => escapeQuery(`${value}`, LIKE_SPECIAL_CHARS);

const castValue = (value: unknown, attribute: Attribute | null) => {
  if (!attribute || value === null || isSqlWrapper(value) || !types.isScalar(attribute.type)) {
    return value;
  }

  return createField(attribute).toFilterValue(value);
};

/**
 * Builds raw SQL conditions on a column. RQB calls `RAW` with the table being filtered, so the
 * column is resolved there and stays correctly aliased inside nested `EXISTS` queries.
 */
const rawCondition =
  (column: string, build: (col: SQL) => SQL) =>
  (table: Record<string, unknown>): SQL =>
    build(sql`${table[column]}`);

const lower = (dialect: OrmDialect, col: SQL) =>
  dialect === 'postgres' ? sql`LOWER(CAST(${col} AS VARCHAR))` : sql`LOWER(${col})`;

const escapeClause = (dialect: OrmDialect) =>
  dialect === 'sqlite' ? sql.raw(` ESCAPE '\\'`) : sql``;

/** Same reading as the Knex query builder: `null`/`undefined` are false, junk throws */
const toNullOperand = (value: unknown): boolean => {
  const recognised = toRecognisedBoolean(value);

  if (recognised === undefined) {
    throw new InvalidBooleanError();
  }

  return recognised ?? false;
};

/** One `{ $operator: value }` on a column */
const operatorFilter = (
  column: string,
  operator: string,
  rawValue: unknown,
  attribute: Attribute | null,
  ctx: WhereContext
): RqbFilter => {
  const { dialect } = ctx;

  // A subquery value: compare the column with its result
  const subquery = toSubquery(rawValue);
  if (subquery) {
    const comparisons: Record<string, string> = {
      $eq: '=',
      $ne: '<>',
      $in: 'IN',
      $notIn: 'NOT IN',
      $gt: '>',
      $gte: '>=',
      $lt: '<',
      $lte: '<=',
    };
    if (!comparisons[operator]) {
      throw new Error(`Operator ${operator} does not accept a subquery`);
    }
    return {
      RAW: rawCondition(column, (col) => sql`${col} ${sql.raw(comparisons[operator])} ${subquery}`),
    };
  }

  // A list given to a single-value operator means "any of them"
  if (Array.isArray(rawValue) && !isOperatorOfType('array', operator)) {
    return { OR: rawValue.map((value) => operatorFilter(column, operator, value, attribute, ctx)) };
  }

  const cast = (value: unknown) => castValue(value, attribute);
  const like = (pattern: string, negate = false, insensitive = false) => ({
    RAW: rawCondition(column, (col) => {
      const left = insensitive ? lower(dialect, col) : col;
      const right = insensitive ? sql`LOWER(${pattern})` : sql`${pattern}`;
      const op = negate ? sql.raw(' NOT LIKE ') : sql.raw(' LIKE ');
      return sql`${left}${op}${right}${escapeClause(dialect)}`;
    }),
  });

  switch (operator) {
    case '$near': {
      if (attribute?.type !== 'vector') {
        throw new Error(`$near only applies to vector attributes`);
      }
      const near = toNearOperand(rawValue);
      assertDimensions(near.vector, (attribute as { dimensions?: number }).dimensions, column);
      return {
        RAW: rawCondition(
          column,
          (col) =>
            sql`${vectorDistance(dialect, col, near.vector, near.metric)} <= ${near.distance}`
        ),
      };
    }
    case '$not':
      return { NOT: columnFilter(column, rawValue, attribute, ctx) };
    case '$in':
      return { [column]: { in: castArray(rawValue).map(cast) } };
    case '$notIn':
      return { [column]: { notIn: castArray(rawValue).map(cast) } };
    case '$eq':
      return rawValue === null
        ? { [column]: { isNull: true } }
        : { [column]: { eq: cast(rawValue) } };
    case '$ne':
      return rawValue === null
        ? { [column]: { isNotNull: true } }
        : { [column]: { ne: cast(rawValue) } };
    case '$eqi':
    case '$nei': {
      if (rawValue === null) {
        return { [column]: operator === '$eqi' ? { isNull: true } : { isNotNull: true } };
      }
      const op = sql.raw(operator === '$eqi' ? ' = ' : ' <> ');
      return {
        RAW: rawCondition(column, (col) => sql`${lower(dialect, col)}${op}LOWER(${`${rawValue}`})`),
      };
    }
    case '$gt':
      return { [column]: { gt: cast(rawValue) } };
    case '$gte':
      return { [column]: { gte: cast(rawValue) } };
    case '$lt':
      return { [column]: { lt: cast(rawValue) } };
    case '$lte':
      return { [column]: { lte: cast(rawValue) } };
    case '$null':
      return { [column]: toNullOperand(rawValue) ? { isNull: true } : { isNotNull: true } };
    case '$notNull':
      return { [column]: toNullOperand(rawValue) ? { isNotNull: true } : { isNull: true } };
    case '$between': {
      const [from, to] = castArray(rawValue).map(cast);
      return { [column]: { gte: from, lte: to } };
    }
    case '$startsWith':
      return like(`${escapeLike(rawValue)}%`);
    case '$startsWithi':
      return like(`${escapeLike(rawValue)}%`, false, true);
    case '$endsWith':
      return like(`%${escapeLike(rawValue)}`);
    case '$endsWithi':
      return like(`%${escapeLike(rawValue)}`, false, true);
    case '$contains':
      return like(`%${escapeLike(rawValue)}%`);
    case '$notContains':
      return like(`%${escapeLike(rawValue)}%`, true);
    case '$containsi':
      return like(`%${escapeLike(rawValue)}%`, false, true);
    case '$notContainsi':
      return like(`%${escapeLike(rawValue)}%`, true, true);
    case '$jsonSupersetOf': {
      // as Knex: a JSON object or array is serialized, and a JSON string normalized
      const json = jsonOperand(rawValue);
      if (dialect === 'postgres') {
        return { RAW: rawCondition(column, (col) => sql`${col} @> ${json}`) };
      }
      if (dialect === 'mysql') {
        return { RAW: rawCondition(column, (col) => sql`json_contains(${col}, ${json})`) };
      }
      throw new Error(`Operator $jsonSupersetOf is not supported on ${dialect}`);
    }
    default:
      throw new Error(`Undefined attribute level operator ${operator}`);
  }
};

/** The filter on one column: a value, a list of values, or an object of operators */
const columnFilter = (
  column: string,
  value: unknown,
  attribute: Attribute | null,
  ctx: WhereContext
): RqbFilter => {
  if (!isRecord(value)) {
    if (Array.isArray(value)) {
      return { [column]: { in: value.map((v) => castValue(v, attribute)) } };
    }
    return operatorFilter(column, '$eq', value, attribute, ctx);
  }

  const conditions = Object.entries(value).map(([operator, operand]) => {
    if (!isOperatorOfType('where', operator)) {
      throw new Error(`Undefined attribute level operator ${operator}`);
    }
    return operatorFilter(column, operator, operand, attribute, ctx);
  });

  return conditions.length === 1 ? conditions[0] : { AND: conditions };
};

const columnName = (meta: Meta, key: string) => {
  const attribute = meta.attributes[key] as { columnName?: string } | undefined;
  return attribute?.columnName ?? key;
};

/**
 * A filter on the target of a relation: either a filter object on the target's attributes, or
 * a value / operator applied to the target's id (`{ author: 1 }`, `{ author: { $in: [1, 2] } }`).
 */
const targetFilter = (targetUid: string, where: unknown, ctx: WhereContext): RqbFilter => {
  const targetMeta = ctx.metadata.get(targetUid);

  if (!isRecord(where)) {
    return columnFilter('id', where, targetMeta.attributes.id ?? null, ctx);
  }

  const keys = Object.keys(where);
  const operatorKeys = keys.filter((key) => isOperator(key));

  if (operatorKeys.length > 0 && operatorKeys.length !== keys.length) {
    throw new Error('Operator and non-operator keys cannot be mixed in a relation where clause');
  }

  if (operatorKeys.length > 1) {
    throw new Error(
      `Only one operator key is allowed in a relation where clause, but found: ${operatorKeys}`
    );
  }

  if (operatorKeys.length === 1) {
    const [operator] = operatorKeys;
    const operand = where[operator];
    const filtersTargetFields =
      operator === '$not' && isRecord(operand) && Object.keys(operand).some((k) => !isOperator(k));

    if (!isOperatorOfType('group', operator) && !filtersTargetFields) {
      return columnFilter('id', { [operator]: operand }, targetMeta.attributes.id ?? null, ctx);
    }
  }

  return toRqbWhere(targetUid, where, ctx);
};

/**
 * `{ relation: null }`, `{ relation: { $null: true } }`, `{ relation: { id: { $null: true } } }`...
 * keep the rows without a related row, as the Knex engine's LEFT JOIN on the target id does.
 * RQB turns a boolean relation filter into `EXISTS` / `NOT EXISTS`.
 */
const relationExists = (value: unknown): boolean | undefined => {
  if (value === null) {
    return false;
  }

  if (!isRecord(value) || Object.keys(value).length !== 1) {
    return undefined;
  }

  if ('$null' in value) {
    return !toNullOperand(value.$null);
  }

  if ('$notNull' in value) {
    return toNullOperand(value.$notNull);
  }

  // the target id: null only when there is no related row
  if ('id' in value) {
    return relationExists(value.id);
  }

  return undefined;
};

type Truth = 'true' | 'false' | 'unknown';

const and3 = (values: Truth[]): Truth => {
  if (values.includes('false')) return 'false';
  return values.includes('unknown') ? 'unknown' : 'true';
};

const or3 = (values: Truth[]): Truth => {
  if (values.includes('true')) return 'true';
  return values.includes('unknown') ? 'unknown' : 'false';
};

const not3 = (value: Truth): Truth => {
  if (value === 'unknown') return value;
  return value === 'true' ? 'false' : 'true';
};

/** A column filter (a value, or `{ $operator: value }`) on a NULL column */
const columnOnNull = (value: unknown): Truth => {
  if (value === null) {
    return 'true';
  }

  if (!isRecord(value) || isSqlWrapper(value) || isKnexQuery(value)) {
    // `= value`, `IN (...)`: NULL compares to unknown
    return 'unknown';
  }

  return and3(
    Object.entries(value).map(([operator, operand]): Truth => {
      switch (operator) {
        case '$null':
          return toNullOperand(operand) ? 'true' : 'false';
        case '$notNull':
          return toNullOperand(operand) ? 'false' : 'true';
        case '$eq':
          return operand === null ? 'true' : 'unknown';
        case '$not':
          return not3(columnOnNull(operand));
        case '$and':
          return Array.isArray(operand) ? and3(operand.map(columnOnNull)) : 'unknown';
        case '$or':
          return Array.isArray(operand) ? or3(operand.map(columnOnNull)) : 'unknown';
        default:
          return 'unknown';
      }
    })
  );
};

/**
 * How `where` on `uid` reads on the row of NULLs the Knex engine's LEFT JOIN gives an owner
 * without a related row (relations of that row are NULL as well), in SQL's three-valued logic.
 */
const matchesNullRow = (uid: string, where: unknown, ctx: WhereContext): Truth => {
  if (Array.isArray(where)) {
    return and3(where.map((sub) => matchesNullRow(uid, sub, ctx)));
  }

  if (!isRecord(where)) {
    return 'unknown';
  }

  const { attributes } = ctx.metadata.get(uid);

  return and3(
    Object.entries(where).map(([key, value]): Truth => {
      if (key === '$and' || key === '$or') {
        const nested = Array.isArray(value)
          ? value.map((sub) => matchesNullRow(uid, sub, ctx))
          : [];
        return key === '$and' ? and3(nested) : or3(nested);
      }
      if (key === '$not') {
        return not3(matchesNullRow(uid, value, ctx));
      }

      const attribute = attributes[key] as any;
      if (attribute && types.isRelation(attribute.type)) {
        if (!attribute.target) return 'unknown';
        const exists = relationExists(value);
        if (exists !== undefined) return exists ? 'false' : 'true';
        return matchesNullRow(attribute.target, value, ctx);
      }

      return columnOnNull(value);
    })
  );
};

const relationFilter = (attribute: any, where: unknown, ctx: WhereContext): RqbFilter => {
  if (!attribute.target || (attribute.joinTable && !attribute.joinTable.inverseJoinColumn)) {
    throw new Error(`You cannot filter on polymorphic relation ${attribute.relation}`);
  }

  const scopes = (ctx.scope?.(attribute.target, 'select') ?? []).map((scope) =>
    toRqbWhere(attribute.target, scope, ctx)
  );
  const filter = scopes.length
    ? { AND: [targetFilter(attribute.target, where, ctx), ...scopes] }
    : targetFilter(attribute.target, where, ctx);

  // owner -> join rows -> target
  if (attribute.joinTable) {
    const { tableName } = ctx.metadata.get(attribute.target);
    return { [joinTargetKey(attribute.joinTable, tableName)]: filter };
  }

  // morphOne / morphMany through the target's morph join table (media): join rows -> target
  if (attribute.morphBy) {
    const morphAttribute = ctx.metadata.get(attribute.target).attributes[attribute.morphBy] as any;
    if (morphAttribute?.joinTable) {
      return { [relationKey(morphAttribute.joinTable.joinColumn.name)]: filter };
    }
  }

  return filter;
};

/**
 * Combines filters as `AND` / `OR`. Like Knex, which drops an empty where group, empty filters
 * are left out, and a group without filters is no filter.
 */
const group = (kind: 'AND' | 'OR', filters: RqbFilter[]): RqbFilter => {
  const kept = filters.filter((filter) => Object.keys(filter).length > 0);
  if (kept.length === 0) return {};
  return kept.length === 1 ? kept[0] : { [kind]: kept };
};

/**
 * `{ $not: { relation: filter } }` as the Knex engine runs it. Knex joins the relation, so
 * `NOT (target.column = x)` is NULL, and false, for a row without a related entry. A `NOT EXISTS`
 * would match that row, so the negation goes inside the relation instead:
 * `{ relation: { $not: filter } }`, and `{ $not: { relation: null } }` keeps the rows that have one.
 */
const negatedRelationFilter = (
  uid: string,
  value: unknown,
  ctx: WhereContext
): RqbFilter | undefined => {
  if (!isRecord(value) || Object.keys(value).length !== 1) {
    return undefined;
  }

  const [[key, filter]] = Object.entries(value);
  const attribute = ctx.metadata.get(uid).attributes[key];
  if (!attribute || !types.isRelation(attribute.type)) {
    return undefined;
  }

  const exists = relationExists(filter);
  if (exists !== undefined) {
    return { [relationKey(key)]: !exists };
  }

  return toRqbWhere(uid, { [key]: { $not: filter } }, ctx);
};

/**
 * Converts the `where` of a query on `uid` into an RQB filter for that model's table.
 */
export function toRqbWhere(uid: string, where: unknown, ctx: WhereContext): RqbFilter {
  if (Array.isArray(where)) {
    return group(
      'AND',
      where.map((sub) => toRqbWhere(uid, sub, ctx))
    );
  }

  if (!isRecord(where)) {
    throw new Error('Where must be an array or an object');
  }

  const meta = ctx.metadata.get(uid);
  const conditions: RqbFilter[] = [];

  for (const [key, value] of Object.entries(where)) {
    if (isOperatorOfType('group', key)) {
      if (!Array.isArray(value)) {
        throw new Error(`Operator ${key} must be an array`);
      }
      const nested = value.map((sub) => toRqbWhere(uid, sub, ctx));
      conditions.push(group(key === '$and' ? 'AND' : 'OR', nested));
      continue;
    }

    if (key === '$not') {
      const negated = negatedRelationFilter(uid, value, ctx);
      if (negated) {
        conditions.push(negated);
        continue;
      }

      const inner = toRqbWhere(uid, value, ctx);
      conditions.push(Object.keys(inner).length > 0 ? { NOT: inner } : {});
      continue;
    }

    if (isOperatorOfType('where', key)) {
      throw new Error(
        `Only $and, $or and $not can only be used as root level operators. Found ${key}.`
      );
    }

    const attribute = meta.attributes[key];

    if (!attribute) {
      // a raw column name, as the Knex query builder allowed
      conditions.push(columnFilter(key, value, null, ctx));
      continue;
    }

    if (types.isRelation(attribute.type)) {
      const exists = relationExists(value);
      if (exists !== undefined) {
        conditions.push({ [relationKey(key)]: exists });
        continue;
      }

      const filter = { [relationKey(key)]: relationFilter(attribute, value, ctx) };
      // a filter the Knex engine's row of NULLs matches keeps the rows without a related row too
      const nullRow =
        'target' in attribute && attribute.target
          ? matchesNullRow(attribute.target, value, ctx)
          : 'unknown';
      conditions.push(
        nullRow === 'true' ? { OR: [filter, { [relationKey(key)]: false }] } : filter
      );
      continue;
    }

    if (types.isScalar(attribute.type)) {
      conditions.push(columnFilter(columnName(meta, key), value, attribute, ctx));
      continue;
    }

    throw new Error(`You cannot filter on ${attribute.type} types`);
  }

  return group('AND', conditions);
}

/**
 * The `_q` full-text-ish search: the id, string and (for numeric queries) number columns,
 * matched with LIKE, as the Knex query builder does (`ILIKE` on a text cast for Postgres).
 */
export function toRqbSearch(uid: string, query: string, ctx: WhereContext): RqbFilter {
  const meta = ctx.metadata.get(uid);
  const pattern = `%${escapeQuery(query, '*%\\')}%`;
  const isNumeric = !Number.isNaN(Number(query));

  const columns = ['id'];
  for (const [name, attribute] of Object.entries(meta.attributes)) {
    if (!types.isScalar(attribute.type) || (attribute as any).searchable === false) {
      continue;
    }
    if (types.isString(attribute.type) || (isNumeric && types.isNumber(attribute.type))) {
      columns.push(name);
    }
  }

  return {
    RAW: (table: Record<string, unknown>) =>
      sql`(${sql.join(
        columns.map((name) => {
          const col = sql`${table[columnName(meta, name)]}`;
          switch (ctx.dialect) {
            case 'postgres':
              return sql`${col}::text ILIKE ${pattern}`;
            case 'sqlite':
              return sql`${col} LIKE ${pattern} ESCAPE '\\'`;
            default:
              return sql`${col} LIKE ${pattern}`;
          }
        }),
        sql.raw(' OR ')
      )})`,
  };
}
