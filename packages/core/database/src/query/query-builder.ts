import _ from 'lodash';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import type { Database } from '..';

import { DatabaseError } from '../errors';
import { transactionCtx } from '../transaction-context';
import type { Executor, Transaction } from '../connection';
import { isSQLQuery, raw, ref } from '../utils/sql';
import * as helpers from './helpers';
import {
  and,
  columnRef,
  emptySelect,
  renderDelete,
  renderInsert,
  renderSelect,
  renderTruncate,
  renderUpdate,
  type SelectParts,
} from './sql-builder';
import type { Join } from './helpers/join';
import type { OrderByValue } from './helpers/order-by';
import type { QueryScopeContext } from './scopes';

interface State {
  type: 'select' | 'insert' | 'update' | 'delete' | 'count' | 'max' | 'min' | 'truncate';
  select: Array<string | SQLWrapper>;
  count: string | null;
  max: string | null;
  min: string | null;
  first: boolean;
  data: Record<string, unknown> | (null | Record<string, unknown>)[] | null;
  where: Record<string, unknown>[];
  joins: Join[];
  populate: object | null;
  limit: number | null;
  offset: number | null;
  transaction: any;
  forUpdate: boolean;
  onConflict: any;
  merge: any;
  ignore: boolean;
  orderBy: any[];
  groupBy: any[];
  increments: any[];
  decrements: any[];
  aliasCounter: number;
  filters: any;
  search: string;
  processed: boolean;
  /** False for the subquery of a join scope, so it does not apply the scope conditions twice */
  scoped: boolean;
}

export interface QueryBuilder extends SQLWrapper {
  alias: string;
  state: State;
  /** A SQL fragment, with knex-style `??` (identifier) and `?` (value) placeholders */
  raw: (text: string, bindings?: unknown[] | unknown) => SQL;

  getAlias(): string;

  clone(): QueryBuilder;

  select(args: string | SQLWrapper | Array<string | SQLWrapper>): QueryBuilder;

  addSelect(args: string | string[]): QueryBuilder;

  insert<TData extends Record<string, unknown> | Record<string, unknown>[]>(
    data: TData
  ): QueryBuilder;

  onConflict(args: any): QueryBuilder;

  merge(args: any): QueryBuilder;

  ignore(): QueryBuilder;

  delete(): QueryBuilder;

  ref(name: string): any;

  update<TData extends Record<string, unknown>>(data: TData): QueryBuilder;

  increment(column: string, amount?: number): QueryBuilder;

  decrement(column: string, amount?: number): QueryBuilder;

  count(count?: string): QueryBuilder;

  max(column: string): QueryBuilder;

  min(column: string): QueryBuilder;

  where(where?: object): QueryBuilder;

  limit(limit: number): QueryBuilder;

  offset(offset: number): QueryBuilder;

  orderBy(orderBy: any): QueryBuilder;

  groupBy(groupBy: any): QueryBuilder;

  populate(populate: any): QueryBuilder;

  search(query: string): QueryBuilder;

  transacting(transaction: any): QueryBuilder;

  forUpdate(): QueryBuilder;

  init(params?: any): QueryBuilder;

  filters(filters: any): void;

  first(): QueryBuilder;

  join(join: any): QueryBuilder;

  mustUseAlias(): boolean;

  aliasColumn(key: any, alias?: string): any;

  shouldUseSubQuery(): boolean;

  runSubQuery(): any;

  processState(): void;

  ensurePaginationOrderStability(): void;

  shouldUseDistinct(): boolean;

  shouldUseDeepSort(): boolean;

  processSelect(): void;

  /** The statement, as a Drizzle SQL object, after processing the state */
  getStatement(overrides?: { limit?: number | null; offset?: number | null }): SQL;

  /** The statement, rendered for the database dialect */
  toSQL(): { sql: string; params: unknown[] };

  /** The statement as a parenthesized subquery, to use as a value in another query */
  getSQL(): SQL;

  execute<T>(options?: { mapResults?: boolean }): Promise<T>;

  stream(options?: { mapResults?: boolean }): helpers.ReadableQuery;
}

const isScopedType = (type: State['type']): type is QueryScopeContext['type'] =>
  ['select', 'count', 'update', 'delete'].includes(type);

const createQueryBuilder = (
  uid: string,
  db: Database,
  initialState: Partial<State> = {}
): QueryBuilder => {
  const meta = db.metadata.get(uid);
  const { tableName } = meta;

  const state: State = _.defaults({}, initialState, {
    type: 'select',
    select: [],
    count: null,
    max: null,
    min: null,
    first: false,
    data: null,
    where: [],
    joins: [],
    populate: null,
    limit: null,
    offset: null,
    transaction: null,
    forUpdate: false,
    onConflict: null,
    merge: null,
    ignore: false,
    orderBy: [],
    groupBy: [],
    increments: [],
    decrements: [],
    aliasCounter: 0,
    filters: null,
    search: null,
    processed: false,
    scoped: true,
  });

  const isScoped = () => state.scoped && !db.unstable_scopes.isEmpty();

  // EXISTS, not IN: with IN, SQLite probes the link index once per row and per visible id
  const scopeJoin = (alias: string, targetUid: string, idColumn = 'id') => {
    // A join reads its target, also inside an update or delete
    const wheres = db.unstable_scopes.where({
      uid: targetUid,
      meta: db.metadata.get(targetUid),
      type: 'select',
    });

    if (wheres.length === 0) {
      return undefined;
    }

    // The subquery takes its aliases from this query's counter, so none can shadow an outer alias
    const sub = createQueryBuilder(targetUid, db, {
      scoped: false,
      aliasCounter: state.aliasCounter,
    })
      .select([sql`1`])
      .where({ id: ref(`${alias}.${idColumn}`) });
    wheres.forEach((where) => sub.where(where));

    const query = sub.getSQL();
    state.aliasCounter = sub.state.aliasCounter;

    return sql`exists ${query}`;
  };

  const getAlias = () => {
    const alias = `t${state.aliasCounter}`;

    state.aliasCounter += 1;

    return alias;
  };

  return {
    alias: getAlias(),
    getAlias,
    state,

    clone() {
      return createQueryBuilder(uid, db, state);
    },

    select(args) {
      state.type = 'select';
      state.select = [...new Set(_.castArray(args))];

      return this;
    },

    addSelect(args) {
      state.select = [...new Set([...state.select, ..._.castArray(args)])];

      return this;
    },

    insert(data) {
      state.type = 'insert';
      state.data = data;

      return this;
    },

    onConflict(args) {
      state.onConflict = args;

      return this;
    },

    merge(args) {
      state.merge = args;

      return this;
    },

    ignore() {
      state.ignore = true;

      return this;
    },

    delete() {
      state.type = 'delete';

      return this;
    },

    ref(name) {
      return ref(helpers.toColumnName(meta, name));
    },

    update(data) {
      state.type = 'update';
      state.data = data;

      return this;
    },

    increment(column, amount = 1) {
      state.type = 'update';
      state.increments.push({ column, amount });

      return this;
    },

    decrement(column, amount = 1) {
      state.type = 'update';
      state.decrements.push({ column, amount });

      return this;
    },

    count(count = 'id') {
      state.type = 'count';
      state.count = count;

      return this;
    },

    max(column: string) {
      state.type = 'max';
      state.max = column;

      return this;
    },

    min(column: string) {
      state.type = 'min';
      state.min = column;

      return this;
    },

    where(where: Record<string, unknown> = {}) {
      if (!_.isPlainObject(where)) {
        throw new Error('Where must be an object');
      }

      state.where.push(where);

      return this;
    },

    limit(limit) {
      state.limit = limit;
      return this;
    },

    offset(offset) {
      state.offset = offset;
      return this;
    },

    orderBy(orderBy) {
      state.orderBy = orderBy;
      return this;
    },

    groupBy(groupBy) {
      state.groupBy = groupBy;
      return this;
    },

    populate(populate) {
      state.populate = populate;
      return this;
    },

    search(query) {
      state.search = query;
      return this;
    },

    transacting(transaction) {
      state.transaction = transaction;
      return this;
    },

    forUpdate() {
      state.forUpdate = true;
      return this;
    },

    init(params = {}) {
      const {
        _q: searchQuery,
        filters,
        where,
        select,
        limit,
        offset,
        orderBy,
        groupBy,
        populate,
      } = params;

      if (where != null) {
        this.where(where);
      }

      if (searchQuery != null) {
        this.search(searchQuery);
      }

      if (select != null) {
        this.select(select);
      } else {
        this.select('*');
      }

      if (limit != null) {
        this.limit(limit);
      }

      if (offset != null) {
        this.offset(offset);
      }

      if (orderBy != null) {
        this.orderBy(orderBy);
      }

      if (groupBy != null) {
        this.groupBy(groupBy);
      }

      if (populate != null) {
        this.populate(populate);
      }

      if (filters != null) {
        this.filters(filters);
      }

      return this;
    },

    filters(filters) {
      state.filters = filters;
    },

    first() {
      state.first = true;
      return this;
    },

    join(join) {
      if (!join.targetField) {
        state.joins.push(join);
        return this;
      }

      const model = db.metadata.get(uid);
      const attribute = model.attributes[join.targetField];

      helpers.createJoin(
        { db, qb: this, uid },
        {
          alias: this.alias,
          refAlias: join.alias,
          attributeName: join.targetField,
          attribute,
        }
      );

      return this;
    },

    mustUseAlias() {
      return ['select', 'count'].includes(state.type);
    },

    aliasColumn(key: string | unknown, alias: string): string | unknown {
      if (typeof key !== 'string') {
        return key;
      }

      if (key.indexOf('.') >= 0) {
        return key;
      }

      if (alias != null) {
        return `${alias}.${key}`;
      }

      return this.mustUseAlias() ? `${this.alias}.${key}` : key;
    },

    raw,

    shouldUseSubQuery() {
      return ['delete', 'update'].includes(state.type) && state.joins.length > 0;
    },

    runSubQuery() {
      const originalType = state.type;

      // Build the inner SELECT from a clone that stays `select`, so the outer write
      // state is never mutated. clone() shallow-merges state (shared where/joins,
      // new alias) — preserve the original alias because joins were already baked
      // against it. The clone inherits processed: true and must only read shared arrays.
      const sub = this.clone();
      sub.alias = this.alias;
      // The clone shares these arrays: on the inner SELECT they would make it an UPDATE
      sub.state.increments = [];
      sub.state.decrements = [];
      const subQuery = sub.select('id').getStatement();

      // MySQL cannot read the table it changes in a direct subquery: select from a derived table
      const where = sql`${sql.identifier('id')} in (select ${sql.identifier('id')} from (${subQuery}) as ${sql.identifier('subQuery')})`;
      const table = db.table(tableName);

      if (originalType === 'delete') {
        return renderDelete(table, where);
      }

      return renderUpdate({
        table,
        data: state.data as Record<string, unknown> | null,
        increments: state.increments,
        decrements: state.decrements,
        where,
      });
    },

    processState() {
      if (this.state.processed) {
        return;
      }

      state.orderBy = helpers.processOrderBy(state.orderBy, { qb: this, uid, db });

      if (state.filters != null) {
        if (typeof state.filters === 'function') {
          const filters = state.filters({ qb: this, uid, meta, db });

          if (filters != null) {
            state.where.push(filters);
          }
        } else {
          state.where.push(state.filters);
        }
      }

      const scopeType = isScoped() && isScopedType(state.type) ? state.type : null;

      // Copy instead of push: clones share the state.where array, so a push would scope them twice
      if (scopeType) {
        state.where = [...state.where, ...db.unstable_scopes.where({ uid, meta, type: scopeType })];
      }

      state.where = helpers.processWhere(state.where, { qb: this, uid, db });

      // After processWhere, so the joins that filters add are scoped too
      if (scopeType) {
        state.joins = state.joins.map((join) =>
          join.uid ? { ...join, scope: scopeJoin(join.alias, join.uid, join.idColumn) } : join
        );
      }

      // processWhere emits bare root columns while type is still update/delete
      // (mustUseAlias is false). Qualify them now that joins from the relation
      // predicate are known, so overlapping names (published_at, locale, id) are not ambiguous.
      if (this.shouldUseSubQuery()) {
        state.where = helpers.qualifyRootColumns(state.where, this.alias);
      }

      state.populate = helpers.processPopulate(state.populate, { qb: this, uid, db });

      state.data = helpers.toRow(meta, state.data);

      this.ensurePaginationOrderStability();

      this.processSelect();

      this.state.processed = true;
    },

    /**
     * OFFSET/LIMIT without a unique ORDER BY is undefined behavior on SQL databases (notably MySQL).
     * That can repeat or skip rows across pages. Deep sort already appends a primary-key tie-breaker;
     * for all other paginated selects, append id ASC when it is not already the last sort key.
     */
    ensurePaginationOrderStability() {
      if (state.type !== 'select' || state.first) {
        return;
      }

      if (state.limit === null && state.offset === null) {
        return;
      }

      if (state.limit === -1) {
        return;
      }

      if (this.shouldUseDeepSort()) {
        return;
      }

      if (!meta.attributes.id) {
        return;
      }

      const idColumnName = helpers.toColumnName(meta, 'id');
      const aliasedId = this.aliasColumn(idColumnName);
      const lastOrder = state.orderBy[state.orderBy.length - 1];

      if (lastOrder && lastOrder.column === aliasedId) {
        return;
      }

      state.orderBy = [...state.orderBy, { column: aliasedId, order: 'asc' }];
    },

    shouldUseDistinct() {
      return state.joins.length > 0 && _.isEmpty(state.groupBy);
    },

    shouldUseDeepSort() {
      return (
        state.orderBy
          .filter((ob: any) => 'column' in ob && ob.column.indexOf('.') >= 0)
          .filter((ob: any) => {
            const col = ob.column.split('.');

            for (let i = 0; i < col.length - 1; i += 1) {
              const el = col[i];

              // order by "rel"."xxx"
              const isRelationAttribute = meta.attributes[el]?.type === 'relation';

              // order by "t2"."xxx"
              const isAliasedRelation = Object.values(state.joins)
                .map((join) => join.alias)
                .includes(el);

              if (isRelationAttribute || isAliasedRelation) {
                return true;
              }
            }

            return false;
          }).length > 0
      );
    },

    processSelect() {
      state.select = state.select.map((field) => {
        if (isSQLQuery(field)) {
          return field;
        }

        return helpers.toColumnName(meta, field);
      });

      if (this.shouldUseDistinct()) {
        const joinsOrderByColumns = state.joins.flatMap((join) => {
          return Object.keys(join.orderBy ?? {}).map((key) => this.aliasColumn(key, join.alias));
        });
        // Only include column-based orderBy entries here (raw expressions are handled below)
        const orderByColumns = state.orderBy
          .filter((ob: any) => 'column' in ob)
          .map((ob: any) => ob.column);

        state.select = [...new Set([...joinsOrderByColumns, ...orderByColumns, ...state.select])];

        // PostgreSQL requires every ORDER BY expression to appear in the SELECT list when
        // SELECT DISTINCT is used. Raw expressions (e.g. the `status` CASE ranking) are not
        // plain columns, so add them explicitly — using the same builder/alias as the ORDER BY
        // so the rendered SQL matches and PostgreSQL accepts the query. The deep-sort path
        // dedupes via row numbering instead of DISTINCT, so it strips these out later.
        const rawOrderByExpressions = state.orderBy
          .filter((ob: any) => 'rawExpression' in ob)
          .map((ob: any) =>
            helpers.buildStatusSortExpression(db, tableName, this.alias, ob.isI18n)
          );

        // Expressions with bound values (e.g. a vector distance) render with new placeholders
        // each time, so Postgres would not match them: select them under an alias, and sort
        // by the alias.
        const expressionOrderBy = state.orderBy
          .map((ob: any, index: number) => ({ ob, index }))
          .filter(({ ob }: any) => 'expression' in ob && !ob.selectedAs);
        const aliasedExpressions = expressionOrderBy.map(({ ob, index }: any) => {
          const name = `__strapi_order_by__expr_${index}`;
          ob.selectedAs = name;
          return sql`${ob.expression} as ${sql.identifier(name)}`;
        });

        state.select = [...state.select, ...rawOrderByExpressions, ...aliasedExpressions];
      }
    },

    getStatement(overrides = {}) {
      if (!state.type) {
        this.select('*');
      }

      // The state should always be processed before calling shouldUseSubQuery as it
      // relies on the presence or absence of joins to determine the need of a subquery
      this.processState();

      if (this.shouldUseSubQuery()) {
        return this.runSubQuery();
      }

      const client = db.dialect.client;
      const table = db.table(tableName);
      const from = this.mustUseAlias() ? sql`${table} as ${sql.identifier(this.alias)}` : table;

      const where = helpers.buildWhere(state.where as any, { client });
      const search = state.search
        ? helpers.buildSearch(state.search, { qb: this, db, uid })
        : undefined;
      const conditions = [where, search].filter((condition): condition is SQL => !!condition);

      switch (state.type) {
        case 'insert': {
          const rows = _.castArray(state.data ?? {}) as Array<Record<string, unknown>>;
          const returning =
            db.dialect.useReturning() && _.has(meta.attributes, 'id') ? ['id'] : undefined;

          return renderInsert({
            table,
            rows: rows.map((row) => row ?? {}),
            client,
            returning,
            onConflict: state.onConflict,
            merge: state.merge,
            ignore: state.ignore,
          });
        }
        case 'update': {
          return renderUpdate({
            table,
            data: state.data as Record<string, unknown> | null,
            increments: state.increments,
            decrements: state.decrements,
            where: and(conditions),
          });
        }
        case 'delete': {
          return renderDelete(table, and(conditions));
        }
        case 'truncate': {
          return sql.join(renderTruncate(table, tableName, client), sql`; `);
        }
        default:
          break;
      }

      const parts: SelectParts = emptySelect(from);
      parts.where = conditions;

      switch (state.type) {
        case 'select': {
          parts.columns = state.select.map((column) => {
            const aliased = this.aliasColumn(column);
            return typeof aliased === 'string'
              ? columnRef(aliased)
              : (aliased as SQLWrapper).getSQL();
          });
          parts.distinct = this.shouldUseDistinct();
          break;
        }
        case 'count': {
          const dbColumnName = this.aliasColumn(helpers.toColumnName(meta, state.count)) as string;
          parts.columns = [
            this.shouldUseDistinct()
              ? sql`count(distinct ${columnRef(dbColumnName)}) as ${sql.identifier('count')}`
              : sql`count(${columnRef(dbColumnName)}) as ${sql.identifier('count')}`,
          ];
          break;
        }
        case 'max':
        case 'min': {
          const column = state.type === 'max' ? state.max : state.min;
          const dbColumnName = this.aliasColumn(helpers.toColumnName(meta, column)) as string;
          parts.columns = [
            sql`${sql.raw(state.type)}(${columnRef(dbColumnName)}) as ${sql.identifier(state.type)}`,
          ];
          break;
        }
        default: {
          throw new Error('Unknown query type');
        }
      }

      parts.forUpdate = state.forUpdate;
      parts.limit = state.first ? 1 : state.limit;
      parts.offset = state.offset;

      if ('limit' in overrides) {
        parts.limit = overrides.limit ?? null;
      }
      if ('offset' in overrides) {
        parts.offset = overrides.offset ?? null;
      }

      if (state.groupBy.length > 0) {
        parts.groupBy = _.castArray(state.groupBy).map((column: unknown) =>
          typeof column === 'string' ? columnRef(column) : (column as SQLWrapper).getSQL()
        );
      }

      /**
       * Join `orderBy` (e.g. join-table ordinal for relations) must precede root `state.orderBy`
       * when both are emitted. Otherwise pagination stability (`ensurePaginationOrderStability`)
       * appending `id ASC` on the root alias wins over distinct target ids and breaks relation ordering.
       */
      if (state.joins.length > 0) {
        const joins = helpers.buildJoins(db, state.joins);
        parts.joins = joins.joins;
        parts.orderBy.push(...joins.orderBy);
      }

      if (state.orderBy.length > 0) {
        // `processState` normalizes entries to OrderByValue[] (string/object input from `.init()`).
        parts.orderBy.push(
          ...(state.orderBy as Array<OrderByValue & { selectedAs?: string }>).map((entry) =>
            entry.selectedAs
              ? {
                  expression: sql.identifier(entry.selectedAs) as unknown as SQL,
                  order: entry.order,
                }
              : helpers.toOrderTerm(db, tableName, this.alias, entry)
          )
        );
      }

      if (this.shouldUseDeepSort()) {
        return renderSelect(helpers.wrapWithDeepSort(parts, { qb: this, db, uid }), client);
      }

      return renderSelect(parts, client);
    },

    getSQL() {
      return sql`(${this.getStatement()})`;
    },

    toSQL() {
      return db.connection.toSQL(this.getStatement());
    },

    async execute({ mapResults = true } = {}) {
      try {
        const statement = this.getStatement();

        const executor: Executor =
          (transactionCtx.get() as Transaction | null | undefined) ??
          (state.transaction as Transaction | null) ??
          db.connection;

        const { queryTimeout } = db.config.settings;
        const timeout = db.dialect.client === 'sqlite' ? undefined : queryTimeout;

        let rows: any;

        if (state.type === 'truncate' && db.dialect.client === 'sqlite') {
          // the sequence table only exists once a table used AUTOINCREMENT
          const [truncate, resetSequence] = renderTruncate(
            db.table(tableName),
            tableName,
            'sqlite'
          );
          await executor.execute(truncate);
          await executor.execute(resetSequence).catch(() => undefined);
          return undefined as any;
        }

        const result = await executor.execute(statement, { timeout });

        switch (state.type) {
          case 'insert': {
            if (result.rows.length > 0) {
              rows = result.rows;
            } else if (result.insertId && result.affectedRows > 0) {
              rows = [result.insertId];
            } else {
              rows = [];
            }
            break;
          }
          case 'update':
          case 'delete': {
            rows = result.affectedRows;
            break;
          }
          case 'truncate': {
            rows = undefined;
            break;
          }
          default: {
            rows = state.first ? result.rows[0] : result.rows;
          }
        }

        if (state.populate && rows != null) {
          await helpers.applyPopulate(_.castArray(rows), state.populate, {
            qb: this,
            uid,
            db,
          });
        }

        let results = rows;
        if (mapResults && state.type === 'select') {
          results = helpers.fromRow(meta, rows);
        }

        return results;
      } catch (error) {
        if (error instanceof Error) {
          db.dialect.transformErrors(error);
        } else {
          throw error;
        }
      }
    },

    stream({ mapResults = true } = {}) {
      if (state.type === 'select') {
        return new helpers.ReadableQuery({ qb: this, db, uid, mapResults });
      }

      throw new DatabaseError(
        `query-builder.stream() has been called with an unsupported query type: "${state.type}"`
      );
    },
  };
};

export default createQueryBuilder;
