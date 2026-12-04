import _ from 'lodash';
import { sql, type SQL } from 'drizzle-orm';

import type { Database } from '../..';
import {
  columnRef,
  emptySelect,
  renderOrderBy as renderOrderByClause,
  renderSelect,
  type ClientName,
  type OrderTerm,
  type SelectParts,
} from '../sql-builder';

import * as types from '../../utils/types';
import { createJoin } from './join';
import { toColumnName } from './transform';
import { assertDimensions, toNearestOperand, vectorDistance } from './vector';

import type { Ctx } from '../types';

type OrderByCtx = Ctx & { alias?: string };
type OrderBy = string | { [key: string]: 'asc' | 'desc' } | OrderBy[];
type OrderByColumnValue = { column: string; order?: 'asc' | 'desc' };
type OrderByRawValue = { rawExpression: 'status'; isI18n?: boolean; order?: 'asc' | 'desc' };
/** An arbitrary expression, e.g. a vector distance */
type OrderByExpressionValue = { expression: SQL; order?: 'asc' | 'desc' };
export type OrderByValue = OrderByColumnValue | OrderByRawValue | OrderByExpressionValue;

const COL_STRAPI_ROW_NUMBER = '__strapi_row_number';
const COL_STRAPI_ORDER_BY_PREFIX = '__strapi_order_by';

/**
 * Builds a SQL CASE expression that maps each row to a numeric status rank:
 *   0 = draft/created (no published sibling with same documentId [+ locale])
 *   1 = modified (draft updated_at > published updated_at for same documentId [+ locale])
 *   2 = published
 *
 * @param db - Database instance
 * @param tableName - Actual DB table name (used in correlated subqueries)
 * @param tableAlias - Alias of the table in the outer query (e.g. "t0")
 * @param isI18n - When true, adds a locale condition to avoid cross-locale contamination
 */
export const buildStatusSortExpression = (
  db: Database,
  tableName: string,
  tableAlias: string,
  isI18n = false
): SQL => {
  const outer = (column: string) => columnRef(`${tableAlias}.${column}`);
  const table = db.table(tableName);
  const localeCondition = isI18n ? sql` AND sub.locale = ${outer('locale')}` : sql``;

  return sql`CASE WHEN NOT EXISTS(SELECT 1 FROM ${table} sub WHERE sub.document_id = ${outer('document_id')} AND sub.published_at IS NOT NULL${localeCondition}) THEN 0 WHEN ${outer('updated_at')} > (SELECT MAX(sub.updated_at) FROM ${table} sub WHERE sub.document_id = ${outer('document_id')} AND sub.published_at IS NOT NULL${localeCondition}) THEN 1 ELSE 2 END`;
};

/**
 * Maps processed {@link OrderByValue} entries to order terms. Translates the virtual `status`
 * sort into its SQL expression.
 */
export const toOrderTerm = (
  db: Database,
  tableName: string,
  rootTableAlias: string,
  entry: OrderByValue
): OrderTerm => {
  if ('rawExpression' in entry) {
    return {
      expression: buildStatusSortExpression(db, tableName, rootTableAlias, entry.isI18n),
      order: entry.order,
    };
  }

  if ('expression' in entry) {
    return { expression: entry.expression, order: entry.order };
  }

  return { expression: columnRef(entry.column), order: entry.order };
};

export const processOrderBy = (orderBy: OrderBy, ctx: OrderByCtx): OrderByValue[] => {
  const { db, uid, qb, alias } = ctx;
  const meta = db.metadata.get(uid);
  const { attributes } = meta;

  if (typeof orderBy === 'string') {
    if (orderBy === 'status') {
      if (!attributes.publishedAt || !attributes.documentId) {
        throw new Error(
          `Cannot order by status on model ${uid}: missing publishedAt or documentId`
        );
      }
      const isI18n = 'locale' in attributes;
      return [{ rawExpression: 'status' as const, isI18n, order: undefined }];
    }

    const attribute = attributes[orderBy];

    if (!attribute) {
      throw new Error(`Attribute ${orderBy} not found on model ${uid}`);
    }

    const columnName = toColumnName(meta, orderBy);

    return [{ column: qb.aliasColumn(columnName, alias) }];
  }

  if (Array.isArray(orderBy)) {
    return orderBy.flatMap((value) => processOrderBy(value, ctx));
  }

  if (_.isPlainObject(orderBy)) {
    return Object.entries(orderBy).flatMap(([key, direction]) => {
      const value = orderBy[key];

      if (key === 'status') {
        if (!attributes.publishedAt || !attributes.documentId) {
          throw new Error(
            `Cannot order by status on model ${uid}: missing publishedAt or documentId`
          );
        }
        const isI18n = 'locale' in attributes;
        return [{ rawExpression: 'status' as const, isI18n, order: direction as 'asc' | 'desc' }];
      }

      const attribute = attributes[key];

      if (!attribute) {
        throw new Error(`Attribute ${key} not found on model ${uid}`);
      }

      if (attribute.type === 'vector' && _.isPlainObject(direction)) {
        // { embedding: { $nearest: [...] } }: closest first
        const { $nearest: nearest } = direction as unknown as { $nearest?: unknown };
        if (nearest === undefined) {
          throw new Error(`Ordering by the vector attribute ${key} needs { $nearest: vector }`);
        }
        const { vector, metric } = toNearestOperand(nearest);
        assertDimensions(vector, attribute.dimensions, key);
        const column = columnRef(qb.aliasColumn(toColumnName(meta, key), alias));
        return {
          expression: vectorDistance(db.dialect.client as ClientName, column, vector, metric),
          order: 'asc' as const,
        };
      }

      if (types.isScalar(attribute.type)) {
        const columnName = toColumnName(meta, key);

        return { column: qb.aliasColumn(columnName, alias), order: direction };
      }

      if (attribute.type === 'relation' && 'target' in attribute) {
        const subAlias = createJoin(ctx, {
          alias: alias || qb.alias,
          attributeName: key,
          attribute,
        });

        return processOrderBy(value, {
          db,
          qb,
          alias: subAlias,
          uid: attribute.target,
        });
      }

      throw new Error(`You cannot order on ${attribute.type} types`);
    });
  }

  throw new Error('Invalid orderBy syntax');
};

export const getStrapiOrderColumnAlias = (column: string) => {
  const trimmedColumnName = column.replaceAll('.', '_');

  return `${COL_STRAPI_ORDER_BY_PREFIX}__${trimmedColumnName}`;
};

/**
 * Wraps the original select with deep sorting functionality.
 *
 * Sorting on a relation column (e.g. `author.name`) joins rows of the related table, so a row of
 * the queried table can appear several times. The rows are numbered per id, in sort order, and
 * only the first one of each id is kept.
 */
export const wrapWithDeepSort = (originalQuery: SelectParts, ctx: OrderByCtx): SelectParts => {
  /**
   * Notes:
   * - The generated query has the following flow: baseQuery (filtered unsorted data) -> T (partitioned/sorted data) --> resultQuery (distinct, paginated, sorted data)
   * - Pagination and selection are transferred from the original query to the outer one to avoid pruning rows too early
   * - Filtering (where) has to be done in the deepest sub query possible to avoid processing invalid rows and corrupting the final results
   * - We assume that all necessary joins are done in the original query (`originalQuery`), and every needed column is available with the right name and alias.
   */

  const { db, qb, uid } = ctx;
  const client = db.dialect.client;

  const { tableName } = db.metadata.get(uid);

  // The orderBy is cloned to avoid unwanted mutations of the original object
  const orderBy = _.cloneDeep<OrderByValue[]>(qb.state.orderBy);

  // Separate column-based entries from expression entries (e.g. status)
  const columnOrderBy = orderBy.filter((ob): ob is OrderByColumnValue => 'column' in ob);
  const rawExpressionOrderBy = orderBy.filter((ob): ob is OrderByRawValue => 'rawExpression' in ob);
  const expressionOrderBy = orderBy.filter(
    (ob): ob is OrderByExpressionValue => 'expression' in ob
  );

  // 0. The outer query reads the original table (aliased if needed)
  const resultQueryAlias = qb.getAlias();
  const resultQuery = emptySelect(
    qb.mustUseAlias()
      ? sql`${db.table(tableName)} as ${sql.identifier(resultQueryAlias)}`
      : db.table(tableName)
  );

  // 1. The base query keeps the original filters and joins, but not the selection, the sort
  //    and the pagination: they are applied once duplicates are removed
  const baseQueryAlias = qb.getAlias();
  const baseQuery: SelectParts = {
    ...originalQuery,
    distinct: false,
    orderBy: [],
    limit: null,
    offset: null,
    forUpdate: false,
    columns: [
      // Always select the row id for future manipulation
      columnRef(`${qb.alias}.id`),
      // Select every column used in an order by clause, but alias it for future reference
      // i.e. if t2.name is present in an order by clause:
      //      Then, "t2.name" will become "t2.name as __strapi_order_by__t2_name"
      ...columnOrderBy.map(
        (orderByClause) =>
          sql`${columnRef(orderByClause.column)} as ${sql.identifier(
            getStrapiOrderColumnAlias(orderByClause.column)
          )}`
      ),
      ...expressionOrderBy.map(
        (orderByClause, index) =>
          sql`${orderByClause.expression} as ${sql.identifier(`${COL_STRAPI_ORDER_BY_PREFIX}__expr_${index}`)}`
      ),
    ],
  };

  // 2. Number the rows of each id, in sort order
  const partitionedQueryAlias = qb.getAlias();

  const prefixedOrderBy: OrderTerm[] = [
    ...columnOrderBy.map((orderByClause) => ({
      expression: columnRef(`${baseQueryAlias}.${getStrapiOrderColumnAlias(orderByClause.column)}`),
      order: orderByClause.order,
      nulls: 'last' as const,
    })),
    ...expressionOrderBy.map((orderByClause, index) => ({
      expression: columnRef(`${baseQueryAlias}.${COL_STRAPI_ORDER_BY_PREFIX}__expr_${index}`),
      order: orderByClause.order,
      nulls: 'last' as const,
    })),
  ];

  const windowOrder = prefixedOrderBy.length
    ? sql` ${renderOrderTerms(prefixedOrderBy, client)}`
    : sql``;

  const partitionedQuery = sql`(select ${sql.join(
    [
      columnRef(`${baseQueryAlias}.id`),
      ...prefixedOrderBy.map((term) => term.expression),
      sql`row_number() over (partition by ${columnRef(`${baseQueryAlias}.id`)}${windowOrder}) as ${sql.identifier(
        COL_STRAPI_ROW_NUMBER
      )}`,
    ],
    sql`, `
  )} from (${renderSelect(baseQuery, client)}) as ${sql.identifier(baseQueryAlias)})`;

  // 3. Select and sort the wanted data, joined to the first row of each partition

  // Filter to string-only select items before diffing (SQL items are passed through as-is)
  const stringSelect = qb.state.select.filter((s): s is string => typeof s === 'string');
  const originalSelect = _.difference(
    stringSelect, // Remove column-based order by columns from the initial select
    columnOrderBy.map((orderBy) => orderBy.column)
  )
    // Alias everything in resultQuery
    .map((col) => columnRef(`${resultQueryAlias}.${col}`));

  resultQuery.columns = originalSelect;
  // - Only select the first row for each partition
  // - The "where" statement is applied on baseQuery (and not on resultQuery): an inner join
  //   drops the rows it filtered out
  resultQuery.joins = [
    sql`inner join ${partitionedQuery} as ${sql.identifier(partitionedQueryAlias)} on ${columnRef(
      `${partitionedQueryAlias}.id`
    )} = ${columnRef(`${resultQueryAlias}.id`)} and ${columnRef(
      `${partitionedQueryAlias}.${COL_STRAPI_ROW_NUMBER}`
    )} = 1`,
  ];

  // Re-apply pagination params
  resultQuery.limit = qb.state.first ? 1 : qb.state.limit;
  resultQuery.offset = qb.state.offset;

  // Re-apply the sort using T values, then append the status sorts
  resultQuery.orderBy = [
    ...columnOrderBy.map((orderByClause) => ({
      expression: columnRef(
        `${partitionedQueryAlias}.${getStrapiOrderColumnAlias(orderByClause.column)}`
      ),
      order: orderByClause.order,
    })),
    ...expressionOrderBy.map((orderByClause, index) => ({
      expression: columnRef(
        `${partitionedQueryAlias}.${COL_STRAPI_ORDER_BY_PREFIX}__expr_${index}`
      ),
      order: orderByClause.order,
    })),
    // Rebuild status entries with the correct outer alias (resultQueryAlias)
    ...rawExpressionOrderBy.map((entry) => ({
      expression: buildStatusSortExpression(db, tableName, resultQueryAlias, entry.isI18n),
      order: entry.order,
    })),
    // Add T.id to the order by clause to get consistent results in case several rows have the exact same order
    { expression: columnRef(`${partitionedQueryAlias}.id`), order: 'asc' },
  ];

  return resultQuery;
};

const renderOrderTerms = (terms: OrderTerm[], client: string) => {
  // reuse the select renderer's ORDER BY: it handles NULLS LAST on MySQL
  return renderOrderByClause(terms, client);
};
