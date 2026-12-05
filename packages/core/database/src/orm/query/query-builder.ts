/**
 * Strapi's `QueryBuilder` interface on Drizzle.
 *
 * The entity manager, `db.queryBuilder()` and many internal services speak Strapi's query
 * builder: Strapi `where` syntax, attribute names, populate. This implementation keeps that
 * interface and runs it on the ORM:
 *
 * - selects run as relational queries (`planFind`), with populate in the same query;
 * - `count`, `max` and `min` run as relational queries with an aggregate `extras`;
 * - inserts, updates and deletes use Drizzle's builders; updates and deletes select the matching
 *   ids first, so they accept every filter a read does;
 * - `getKnexQuery()` returns the relational query itself, a Drizzle `SQLWrapper`, so it can be
 *   used as a subquery value in another `where`.
 *
 * - The Knex-only parts of the interface switch the builder to the Knex query builder: `join()`,
 *   `groupBy()`, `ref()` and a raw select expression (`qb.raw`, Knex's own raw builder). The
 *   calls made on this builder are replayed on a Knex one, which builds the query. As a subquery
 *   value, the Knex query is compiled into Drizzle SQL by the `where` (see `knexToSql`); a select
 *   runs on Knex. `runSubQuery()` still throws.
 */
import { Readable } from 'node:stream';
import { inArray, sql } from 'drizzle-orm';
import _ from 'lodash';

import { transactionCtx } from '../../transaction-context';
import { toColumnName } from '../../query/helpers/transform';
import { toWriteRow } from './write';
import { buildWhere, planFind, type FindContext, type QueryType } from './find';

import type { Database } from '../..';
import createKnexQueryBuilder, { type QueryBuilder } from '../../query/query-builder';

type Row = Record<string, unknown>;
type StateType = 'select' | 'insert' | 'update' | 'delete' | 'count' | 'max' | 'min' | 'truncate';

const ID_BATCH = 500;

/** The builder methods a Knex query builder replays, for a query that uses a Knex-only part */
const REPLAYED_METHODS = [
  'getAlias',
  'select',
  'addSelect',
  'where',
  'join',
  'orderBy',
  'groupBy',
  'limit',
  'offset',
  'first',
  'init',
  'populate',
  'search',
  'filters',
  'count',
  'max',
  'min',
] as const;

const unsupported = (feature: string) =>
  new Error(`${feature} is not supported by the Drizzle query engine`);

/** The Drizzle database of the transaction passed to `transacting()`, of the current one, or the root */
export const resolveDb = (db: Database, transaction: unknown) => {
  const orm = db.orm!;
  const explicit = transaction as { db?: unknown } | null;
  const current = transactionCtx.get() as unknown as { db?: unknown } | undefined;

  return explicit?.db ?? current?.db ?? orm.connection.db;
};

export const createDrizzleQueryBuilder = (uid: string, db: Database): QueryBuilder => {
  const meta = db.metadata.get(uid);
  const orm = db.orm!;

  const state = {
    type: 'select' as StateType,
    select: [] as string[],
    aggregate: null as string | null,
    first: false,
    data: null as Row | Row[] | null,
    where: [] as unknown[],
    populate: null as unknown,
    limit: null as number | null,
    offset: null as number | null,
    orderBy: [] as unknown[],
    transaction: null as unknown,
    onConflict: null as string[] | null,
    merge: null as string[] | null,
    ignore: false,
    increments: [] as Array<{ column: string; amount: number }>,
    filters: null as unknown,
    search: null as string | null,
    /** `forUpdate()`: lock the selected rows until the transaction ends */
    lock: false,
    /** The builder calls, replayed on a Knex query builder once a Knex-only part is used */
    calls: [] as Array<[string, unknown[]]>,
    /** Whether the query uses a Knex-only part (`join()`, `groupBy()`, `ref()`, a raw select) */
    joined: false,
    /** Like the Knex query builder, whose own alias is `t0` */
    aliasCounter: 1,
  };

  const context = (): FindContext => ({
    metadata: db.metadata,
    dialect: orm.dialect,
    db: resolveDb(db, state.transaction),
    scope: (targetUid, type) =>
      db.unstable_scopes.isEmpty()
        ? []
        : db.unstable_scopes.where({ uid: targetUid, meta: db.metadata.get(targetUid), type }),
    filterArgs: { qb, db },
  });

  /** `where`, `filters`, `_q` and the query scopes of this model, as one RQB filter */
  const rootWhere = (ctx: FindContext, type: QueryType) =>
    buildWhere(uid, state.where, state.filters as any, ctx, state.search, type);

  const table = () => orm.tables[meta.tableName] as any;

  /** Paginated selects get `id` as the last sort key, so pages never overlap */
  const stableOrder = () => {
    const order = _.castArray(state.orderBy).filter((entry) => entry != null);
    const paginated = (state.limit != null && state.limit !== -1) || state.offset != null;

    if (!paginated || state.first || !meta.attributes.id) {
      return order;
    }

    const last = order[order.length - 1];
    const lastKey =
      typeof last === 'string' ? last : _.isPlainObject(last) && _.last(Object.keys(last as Row));
    const sortsOnRelation = order.some(
      (entry) =>
        _.isPlainObject(entry) &&
        Object.keys(entry as Row).some((key) => meta.attributes[key]?.type === 'relation')
    );

    if (lastKey === 'id' || sortsOnRelation) {
      return order;
    }

    return [...order, { id: 'asc' }];
  };

  const selectQuery = (ctx: FindContext) => {
    const plan = planFind(
      uid,
      {
        select: state.select.length ? state.select : undefined,
        orderBy: stableOrder(),
        limit: state.first ? 1 : (state.limit ?? undefined),
        offset: state.offset ?? undefined,
        populate: state.populate,
        where: state.where,
        filters: state.filters as any,
        _q: state.search ?? undefined,
      },
      ctx
    );

    return { plan, query: ctx.db.query[meta.tableName].findMany(plan.args) };
  };

  const aggregateQuery = (ctx: FindContext) => {
    const column = toColumnName(meta, state.aggregate ?? 'id');
    const where = rootWhere(ctx, state.type === 'count' ? 'count' : 'select');
    const fn = state.type;

    return ctx.db.query[meta.tableName].findFirst({
      columns: {},
      extras: {
        [fn]: (t: Row) =>
          fn === 'count' ? sql`count(${t[column]})` : sql`${sql.raw(fn)}(${t[column]})`,
      },
      ...(where ? { where } : {}),
    });
  };

  /**
   * `SELECT ... FOR UPDATE` on the rows a locking select reads, before it reads them: the lock
   * waits for the transactions that hold those rows, and the read that follows sees what they
   * wrote. RQB has no row locks, so the lock runs the SQL of an RQB query of the matching ids
   * with `for update`. It must be the transaction's first read of them: on MySQL, a plain read
   * would fix the transaction's snapshot before the lock is taken. SQLite has no row locks, and
   * its single connection serialises writers anyway.
   */
  const lockRows = async (ctx: FindContext) => {
    if (orm.dialect === 'sqlite') {
      return;
    }
    const where = rootWhere(ctx, 'select');
    const ids = ctx.db.query[meta.tableName].findMany({
      columns: { id: true },
      ...(where ? { where } : {}),
    });
    await ctx.db.execute(sql`${ids.getSQL()} for update`);
  };

  /** Ids of the rows a write applies to */
  const targetIds = async (ctx: FindContext, type: QueryType) => {
    const where = rootWhere(ctx, type);
    const rows: Array<{ id: unknown }> = await ctx.db.query[meta.tableName].findMany({
      columns: { id: true },
      ...(where ? { where } : {}),
      ...(state.limit != null ? { limit: state.limit } : {}),
    });
    return rows.map((row) => row.id);
  };

  const runInsert = async (ctx: FindContext) => {
    const rows = _.castArray(state.data ?? {}).map((row) => toWriteRow(meta, (row ?? {}) as Row));
    let query = ctx.db.insert(table()).values(rows);
    const target = state.onConflict?.map((column) => table()[column]);

    if (state.onConflict && state.merge) {
      const set = Object.fromEntries(
        state.merge.map((column) => [
          column,
          orm.dialect === 'mysql'
            ? sql`values(${sql.identifier(column)})`
            : sql`excluded.${sql.identifier(column)}`,
        ])
      );
      query =
        orm.dialect === 'mysql'
          ? query.onDuplicateKeyUpdate({ set })
          : query.onConflictDoUpdate({ target, set });
    } else if (state.onConflict && state.ignore) {
      query =
        orm.dialect === 'mysql'
          ? query.onDuplicateKeyUpdate({ set: { id: sql`id` } })
          : query.onConflictDoNothing({ target });
    }

    if (!meta.attributes.id) {
      await query;
      return [];
    }

    if (orm.dialect === 'mysql') {
      // Knex returns `[insertId]` on MySQL; the entity manager derives the other ids from it
      const inserted: Array<{ id: unknown }> = await query.$returningId();
      return inserted.length ? [inserted[0].id] : [];
    }

    return query.returning({ id: table().id });
  };

  const runUpdate = async (ctx: FindContext) => {
    const ids = await targetIds(ctx, 'update');
    const values: Row = toWriteRow(meta, (state.data as Row) ?? {});

    for (const { column, amount } of state.increments) {
      const col = table()[toColumnName(meta, column)];
      values[toColumnName(meta, column)] = sql`${col} + ${amount}`;
    }

    if (ids.length === 0 || Object.keys(values).length === 0) {
      return 0;
    }

    for (const batch of _.chunk(ids, ID_BATCH)) {
      await ctx.db.update(table()).set(values).where(inArray(table().id, batch));
    }

    return ids.length;
  };

  const runDelete = async (ctx: FindContext) => {
    const ids = await targetIds(ctx, 'delete');

    for (const batch of _.chunk(ids, ID_BATCH)) {
      await ctx.db.delete(table()).where(inArray(table().id, batch));
    }

    return ids.length;
  };

  const qb = {
    alias: 't0',
    state: state as any,

    /** The alias the Knex query builder would give, for the tables of a `join()` */
    getAlias() {
      const alias = `t${state.aliasCounter}`;
      state.aliasCounter += 1;
      return alias;
    },

    clone() {
      const copy = createDrizzleQueryBuilder(uid, db);
      Object.assign(copy.state, _.cloneDeep(_.omit(state, 'transaction', 'calls')), {
        transaction: state.transaction,
        calls: [...state.calls],
      });
      return copy;
    },

    select(args: string | string[]) {
      state.type = 'select';
      // `*` selects every column, even next to other columns (`['*', 'id']`), as on Knex
      state.select = _.castArray(args).includes('*') ? [] : [...new Set(_.castArray(args))];
      if (_.castArray(args).some((arg) => typeof arg !== 'string')) {
        // a raw expression: the Knex query builder selects it
        state.joined = true;
      }
      return this;
    },

    addSelect(args: string | string[]) {
      if (_.castArray(args).some((arg) => typeof arg !== 'string')) {
        state.joined = true;
      }
      if (_.castArray(args).includes('*')) {
        state.select = [];
      } else if (state.select.length) {
        state.select = [...new Set([...state.select, ..._.castArray(args)])];
      }
      return this;
    },

    insert(data: Row | Row[]) {
      state.type = 'insert';
      state.data = data;
      return this;
    },

    onConflict(args: string[]) {
      state.onConflict = _.castArray(args);
      return this;
    },

    merge(args: string[]) {
      state.merge = _.castArray(args);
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

    /** A Knex column reference: only the Knex query builder reads it */
    ref(name: string) {
      state.joined = true;
      return db.connection.ref(toColumnName(meta, name));
    },

    update(data: Row) {
      state.type = 'update';
      state.data = data;
      return this;
    },

    increment(column: string, amount = 1) {
      state.type = 'update';
      state.increments.push({ column, amount });
      return this;
    },

    decrement(column: string, amount = 1) {
      state.type = 'update';
      state.increments.push({ column, amount: -amount });
      return this;
    },

    count(column = 'id') {
      state.type = 'count';
      state.aggregate = column;
      return this;
    },

    max(column: string) {
      state.type = 'max';
      state.aggregate = column;
      return this;
    },

    min(column: string) {
      state.type = 'min';
      state.aggregate = column;
      return this;
    },

    where(where: Row = {}) {
      if (!_.isPlainObject(where)) {
        throw new Error('Where must be an object');
      }
      state.where.push(where);
      return this;
    },

    limit(limit: number) {
      state.limit = limit;
      return this;
    },

    offset(offset: number) {
      state.offset = offset;
      return this;
    },

    orderBy(orderBy: unknown) {
      state.orderBy = _.castArray(orderBy);
      return this;
    },

    groupBy(groupBy: unknown) {
      if (!_.isEmpty(groupBy)) {
        state.joined = true;
      }
      return this;
    },

    populate(populate: unknown) {
      state.populate = populate;
      return this;
    },

    search(query: string) {
      state.search = query;
      return this;
    },

    transacting(transaction: unknown) {
      state.transaction = transaction;
      return this;
    },

    forUpdate() {
      state.lock = true;
      return this;
    },

    init(params: Row = {}) {
      const { _q, filters, where, select, limit, offset, orderBy, groupBy, populate } = params;

      if (where != null) this.where(where as Row);
      if (_q != null) this.search(_q as string);
      this.select((select as string[]) ?? '*');
      if (limit != null) this.limit(limit as number);
      if (offset != null) this.offset(offset as number);
      if (orderBy != null) this.orderBy(orderBy);
      if (groupBy != null) this.groupBy(groupBy);
      if (populate != null) this.populate(populate);
      if (filters != null) this.filters(filters);

      return this;
    },

    filters(filters: unknown) {
      state.filters = filters;
    },

    first() {
      state.first = true;
      return this;
    },

    join() {
      state.joined = true;
      return this;
    },

    mustUseAlias: () => false,
    aliasColumn: (key: unknown) => key,
    /** Knex's raw builder: a raw select expression switches the query to the Knex query builder */
    get raw() {
      return db.connection.raw.bind(db.connection);
    },
    shouldUseSubQuery: () => false,
    runSubQuery() {
      throw unsupported('qb.runSubQuery()');
    },
    processState() {},
    ensurePaginationOrderStability() {},
    shouldUseDistinct: () => false,
    shouldUseDeepSort: () => false,
    processSelect() {},

    /** The query as a Drizzle `SQLWrapper`, usable as a subquery value in a `where` */
    getKnexQuery() {
      if (state.joined) {
        return knexBuilder().getKnexQuery();
      }

      const ctx = context();
      if (['count', 'max', 'min'].includes(state.type)) {
        return aggregateQuery(ctx);
      }
      if (state.type === 'select') {
        return selectQuery(ctx).query;
      }
      throw unsupported(`A ${state.type} subquery`);
    },

    async execute<T>({ mapResults = true } = {}): Promise<T> {
      if (state.joined) {
        if (state.type !== 'select') {
          throw unsupported(`A Knex-only query builder method in a ${state.type} query`);
        }
        return knexBuilder().execute<T>({ mapResults });
      }

      const ctx = context();

      try {
        switch (state.type) {
          case 'select': {
            if (state.lock) {
              await lockRows(ctx);
            }
            const { plan, query } = selectQuery(ctx);
            const rows = await plan.map(await query, { mapResults });
            // the Knex engine maps a missing row to null
            return (state.first ? (rows[0] ?? null) : rows) as T;
          }
          case 'count':
          case 'max':
          case 'min': {
            const row = (await aggregateQuery(ctx)) as Row | undefined;
            const value = row?.[state.type] ?? null;
            const result = {
              [state.type]: state.type === 'count' ? Number(value ?? 0) : value,
            };
            return (state.first ? result : [result]) as T;
          }
          case 'insert':
            return (await runInsert(ctx)) as T;
          case 'update':
            return (await runUpdate(ctx)) as T;
          case 'delete':
            return (await runDelete(ctx)) as T;
          case 'truncate':
            await ctx.db.delete(table());
            return undefined as T;
          default:
            throw new Error('Unknown query type');
        }
      } catch (error) {
        if (error instanceof Error) {
          db.dialect.transformErrors((error.cause instanceof Error ? error.cause : error) as Error);
        }
        throw error;
      }
    },

    /** Reads the selection in id order, a batch at a time */
    stream({ mapResults = true } = {}) {
      if (state.type !== 'select') {
        throw new Error(`query-builder.stream() has been called with an unsupported query type`);
      }

      const batchSize = 500;

      async function* rows() {
        let offset = state.offset ?? 0;
        const max = state.limit ?? Infinity;
        let read = 0;

        while (read < max) {
          const copy = qb.clone() as unknown as typeof qb;
          copy.state.orderBy = state.orderBy.length ? state.orderBy : [{ id: 'asc' }];
          copy.state.offset = offset;
          copy.state.limit = Math.min(batchSize, max - read);
          const batch = await copy.execute<Row[]>({ mapResults });
          yield* batch;
          read += batch.length;
          offset += batch.length;
          if (batch.length < copy.state.limit) {
            break;
          }
        }
      }

      return Readable.from(rows()) as any;
    },
  };

  /** The Knex query builder of a query that uses a Knex-only part, with the same calls */
  const knexBuilder = () => {
    const knexQb = createKnexQueryBuilder(uid, db) as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    state.calls.forEach(([method, args]) => knexQb[method](...args));
    return knexQb as unknown as QueryBuilder;
  };

  // Record the calls made from outside (not those `init()` makes), so a Knex builder can replay them
  const recording = { depth: 0 };
  const recorded = qb as unknown as Record<string, (...args: unknown[]) => unknown>;
  REPLAYED_METHODS.forEach((method) => {
    const original = recorded[method];
    recorded[method] = function replayable(this: unknown, ...args: unknown[]) {
      if (recording.depth === 0) {
        state.calls.push([method, args]);
      }
      recording.depth += 1;
      try {
        return original.apply(this, args);
      } finally {
        recording.depth -= 1;
      }
    };
  });

  return qb as unknown as QueryBuilder;
};
