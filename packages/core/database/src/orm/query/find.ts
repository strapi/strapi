/**
 * Strapi `findMany` on the Drizzle relational query API (RQB v2).
 *
 * A query is planned in one pass over the params:
 *
 * - `args`: the RQB arguments (`columns`, `where`, `orderBy`, `limit`, `offset`, `with`).
 *   Every relation Drizzle can express (join columns, join tables, components, morphOne and
 *   morphMany) is loaded by this single query, so a populate costs one round trip.
 * - `map`: turns the RQB rows back into Strapi results. It renames columns to attributes
 *   (`fromRow`), flattens join table rows into their targets, and runs the polymorphic phase:
 *   dynamic zones and morphToOne / morphToMany targets live in a table named by a type column,
 *   so they are loaded with one query per type, for all the rows of a level at once.
 *
 * The params and result shapes are the ones of the Knex query builder, which stays the reference
 * implementation until the Drizzle engine replaces it.
 */
import { sql, type SQL } from 'drizzle-orm';
import { castArray, isPlainObject } from 'lodash';

import * as types from '../../utils/types';
import { fromRow } from '../../query/helpers/transform';
import { joinTargetKey, relationKey } from '../relations';
import { toRqbSearch, toRqbWhere, type RqbFilter } from './where';
import { assertDimensions, toNearestOperand, vectorDistance } from './vector';

import type { Meta, Metadata } from '../../metadata';
import type { DrizzleDatabase } from '../connection';
import type { OrmDialect } from '../tables';

type Row = Record<string, unknown>;
type Direction = 'asc' | 'desc';

export type QueryType = 'select' | 'count' | 'update' | 'delete';

export interface FindContext {
  metadata: Metadata;
  dialect: OrmDialect;
  /** A Drizzle database or transaction with RQB relations */
  db: DrizzleDatabase;
  /** Query scopes (`db.unstable_scopes`): extra conditions for every model a query reads */
  scope?: (uid: string, type: QueryType) => unknown[];
  /** Passed to a `filters` function, as the Knex query builder does */
  filterArgs?: Record<string, unknown>;
}

/** Filters added to every model the query reaches, e.g. by the document service */
type ScopeFilters =
  ((ctx: { meta: Meta; uid: string }) => unknown) | Record<string, unknown> | null;

export interface FindParams {
  _q?: string;
  select?: string | string[];
  where?: unknown;
  filters?: ScopeFilters;
  orderBy?: unknown;
  limit?: number;
  offset?: number;
  populate?: unknown;
}

const tableOf = (uid: string, ctx: { metadata: FindContext['metadata'] }) =>
  ctx.metadata.get(uid).tableName;

interface PopulateValue {
  select?: string | string[];
  where?: unknown;
  orderBy?: unknown;
  sort?: unknown;
  ordering?: Direction;
  populate?: unknown;
  count?: boolean;
  on?: Record<string, PopulateValue | true>;
}

export interface FindPlan {
  args: Row;
  /** `mapResults: false` keeps the root rows keyed by column, as the Knex engine does */
  map(rows: Row[], options?: { mapResults?: boolean }): Promise<Row[]>;
}

const isRecord = (value: unknown): value is Row => isPlainObject(value);

const hasSort = (sort: unknown) =>
  sort != null &&
  !(Array.isArray(sort) && sort.length === 0) &&
  !(isRecord(sort) && !Object.keys(sort).length);

const columnName = (meta: Meta, key: string) => {
  const attribute = meta.attributes[key] as { columnName?: string } | undefined;
  return attribute?.columnName ?? key;
};

/* -------------------------------------------------------------------------------------------- */
/* populate params                                                                               */
/* -------------------------------------------------------------------------------------------- */

/** `true`, `['a', 'b.c']` or `{ a: {...} }` into `{ attribute: PopulateValue }`, relations only */
const normalizePopulate = (meta: Meta, populate: unknown): Record<string, PopulateValue> => {
  if (populate === false || populate == null) {
    return {};
  }

  let map: Record<string, unknown> = {};

  if (populate === true) {
    for (const [name, attribute] of Object.entries(meta.attributes)) {
      if (attribute.type === 'relation') {
        map[name] = true;
      }
    }
  } else if (Array.isArray(populate)) {
    for (const path of populate as string[]) {
      const [root, ...rest] = path.split('.');
      const current = map[root];

      if (rest.length === 0) {
        map[root] = current ?? true;
        continue;
      }

      const nested = rest.join('.');
      if (isRecord(current)) {
        current.populate = [nested].concat((current.populate as string[]) ?? []);
      } else {
        map[root] = { populate: [nested] };
      }
    }
  } else if (isRecord(populate)) {
    map = populate;
  } else {
    throw new Error('Populate must be an object');
  }

  const result: Record<string, PopulateValue> = {};
  for (const [name, value] of Object.entries(map)) {
    const attribute = meta.attributes[name];
    if (attribute && types.isRelation(attribute.type) && value) {
      result[name] = value === true ? {} : (value as PopulateValue);
    }
  }

  return result;
};

/* -------------------------------------------------------------------------------------------- */
/* columns, where, orderBy                                                                       */
/* -------------------------------------------------------------------------------------------- */

const selectColumns = (meta: Meta, select: string | string[] | undefined, required: string[]) => {
  if (select == null || castArray(select).length === 0 || castArray(select).includes('*')) {
    return undefined;
  }

  const columns: Record<string, true> = {};
  for (const key of [...castArray(select), ...required]) {
    columns[columnName(meta, key)] = true;
  }

  return columns;
};

const scopeFilter = (
  uid: string,
  meta: Meta,
  filters: ScopeFilters | undefined,
  ctx: FindContext
) => {
  if (filters == null) {
    return undefined;
  }

  return typeof filters === 'function'
    ? filters({ ...ctx.filterArgs, meta, uid } as { meta: Meta; uid: string })
    : filters;
};

const isEmptyWhere = (value: unknown) =>
  value == null ||
  (isRecord(value) && Object.keys(value).length === 0) ||
  (Array.isArray(value) && value.length === 0);

/** `where`, `filters`, `_q` and the query scopes of the model, as one RQB filter */
export const buildWhere = (
  uid: string,
  where: unknown,
  filters: ScopeFilters | undefined,
  ctx: FindContext,
  search?: string | null,
  type: QueryType = 'select'
): RqbFilter | undefined => {
  const meta = ctx.metadata.get(uid);
  const conditions = [
    where,
    scopeFilter(uid, meta, filters, ctx),
    ...(ctx.scope?.(uid, type) ?? []),
  ]
    .filter((value) => !isEmptyWhere(value))
    .map((value) => toRqbWhere(uid, value, ctx));

  if (search) {
    conditions.push(toRqbSearch(uid, search, ctx));
  }

  if (conditions.length === 0) {
    return undefined;
  }

  return conditions.length === 1 ? conditions[0] : { AND: conditions };
};

/**
 * Strapi `orderBy` into an RQB order. RQB orders by fields of related rows itself; rows reached
 * through a `many` relation are aggregated (`asc(min)` / `desc(max)`), as SQL needs one value.
 */
/**
 * Adds a relation's order to an RQB order object. Several sorts through one relation
 * (`[{ categories: { tags: { name } } }, { categories: { name } }]`) share its key, so they are
 * merged, in the order they come. A column sorted twice keeps its first direction.
 */
const mergeOrder = (
  order: Record<string, unknown>,
  key: string,
  value: Record<string, unknown>
) => {
  const existing = order[key];
  if (!isRecord(existing)) {
    if (existing === undefined) {
      order[key] = value;
    }
    return;
  }
  for (const [nestedKey, nestedValue] of Object.entries(value)) {
    if (isRecord(nestedValue)) {
      mergeOrder(existing, nestedKey, nestedValue);
    } else if (!(nestedKey in existing)) {
      existing[nestedKey] = nestedValue;
    }
  }
};

/**
 * The publication status of a row as a rank, like the Knex engine's status sort:
 * 0 for a draft without a published version, 1 for a draft newer than its published version
 * (modified), 2 otherwise. Versions are matched by document id, and by locale when localized.
 */
const statusRank = (uid: string, table: Row, ctx: FindContext): SQL => {
  const meta = ctx.metadata.get(uid);
  const { attributes } = meta;
  if (!attributes.publishedAt || !attributes.documentId) {
    throw new Error(`Cannot order by status on model ${uid}: missing publishedAt or documentId`);
  }

  const col = (key: string) => columnName(meta, key);
  const sub = (key: string) => sql`${sql.identifier('sub')}.${sql.identifier(col(key))}`;
  const outer = (key: string) => table[col(key)] as SQL;
  const published = sql`${sub('documentId')} = ${outer('documentId')} and ${sub(
    'publishedAt'
  )} is not null${'locale' in attributes ? sql` and ${sub('locale')} = ${outer('locale')}` : sql``}`;
  const from = sql`${sql.identifier(meta.tableName)} ${sql.identifier('sub')}`;

  return sql`case when not exists (select 1 from ${from} where ${published}) then 0 when ${outer(
    'updatedAt'
  )} > (select max(${sub('updatedAt')}) from ${from} where ${published}) then 1 else 2 end`;
};

const toRqbOrderBy = (
  uid: string,
  orderBy: unknown,
  ctx: FindContext,
  aggregated = false
): Record<string, unknown> | RqbOrderCallback => {
  const meta = ctx.metadata.get(uid);
  const order: Record<string, unknown> = {};
  /** Computed sorts (nearest-neighbour distances, status), by their position among the keys */
  const expressions = new Map<string, (table: Row) => SQL>();

  const direction = (value: unknown): string => {
    const dir: Direction = `${value ?? 'asc'}`.toLowerCase() === 'desc' ? 'desc' : 'asc';
    if (!aggregated) {
      return dir;
    }
    return dir === 'asc' ? 'asc(min)' : 'desc(max)';
  };

  const add = (key: string, value: unknown) => {
    if (key === 'status') {
      if (aggregated) {
        throw new Error('Cannot order by status through a relation');
      }
      // a placeholder keeps the sort's position among the other keys
      order.$status ??= direction(value);
      expressions.set('$status', (table) => statusRank(uid, table, ctx));
      return;
    }

    const attribute = meta.attributes[key] as any;
    if (!attribute) {
      throw new Error(`Attribute ${key} not found on model ${uid}`);
    }

    if (attribute.type === 'vector' && isRecord(value) && '$nearest' in value) {
      if (aggregated) {
        throw new Error(`Cannot order by the distance of ${key} through a relation`);
      }
      const { vector, metric } = toNearestOperand(value.$nearest);
      assertDimensions(vector, attribute.dimensions, key);
      const column = columnName(meta, key);
      // a placeholder keeps the sort's position among the other keys
      order[`$nearest:${column}`] = 'asc';
      expressions.set(`$nearest:${column}`, (table) =>
        vectorDistance(ctx.dialect, sql`${table[column]}`, vector, metric)
      );
      return;
    }

    if (types.isScalar(attribute.type)) {
      // a column sorted twice keeps its first direction, as in SQL
      order[columnName(meta, key)] ??= direction(value);
      return;
    }

    if (attribute.type === 'relation' && attribute.target && isRecord(value)) {
      const nested = (target: string, isAggregated: boolean) => {
        const nestedOrder = toRqbOrderBy(target, value, ctx, isAggregated);
        if (typeof nestedOrder === 'function') {
          throw new Error(`Cannot order by a vector distance through the relation ${key}`);
        }
        return nestedOrder;
      };

      if (attribute.joinTable?.inverseJoinColumn) {
        mergeOrder(order, relationKey(key), {
          [joinTargetKey(attribute.joinTable, tableOf(attribute.target, ctx))]: nested(
            attribute.target,
            true
          ),
        });
        return;
      }

      if (attribute.joinColumn) {
        const many = !['oneToOne', 'manyToOne'].includes(attribute.relation);
        mergeOrder(order, relationKey(key), nested(attribute.target, aggregated || many));
        return;
      }
    }

    throw new Error(`Cannot order by ${key} on model ${uid}`);
  };

  for (const entry of castArray(orderBy)) {
    if (typeof entry === 'string') {
      add(entry, 'asc');
    } else if (isRecord(entry)) {
      for (const [key, value] of Object.entries(entry)) {
        add(key, value);
      }
    }
  }

  if (expressions.size === 0) {
    return order;
  }

  // RQB's order object only takes columns and relations: an expression needs the callback form
  return (table, { asc, desc }) =>
    Object.entries(order).map(([key, dir]) => {
      const expression = expressions.get(key);
      const value = expression ? expression(table) : table[key];
      if (typeof dir !== 'string' || value === undefined) {
        throw new Error(
          'A sort on a vector distance or on status cannot be combined with a sort on a relation'
        );
      }
      return dir === 'desc' ? desc(value) : asc(value);
    });
};

type RqbOrderCallback = (
  table: Row,
  operators: { asc(value: unknown): SQL; desc(value: unknown): SQL }
) => SQL[];

/* -------------------------------------------------------------------------------------------- */
/* populate                                                                                      */
/* -------------------------------------------------------------------------------------------- */

interface PopulatePlan {
  /** RQB `with` entry, when the relation is loaded by the main query */
  with?: Row;
  /** Columns of the owner the populate needs */
  columns: string[];
  /** Sets the populated value on each result, from the matching RQB rows */
  apply(rows: Row[], results: Row[]): Promise<void>;
}

/** Splits `mapped` back into one slice per owner, given the number of items each one had */
const split = <T>(mapped: T[], counts: number[]) => {
  const slices: T[][] = [];
  let index = 0;
  for (const count of counts) {
    slices.push(mapped.slice(index, index + count));
    index += count;
  }
  return slices;
};

const isSingle = (attribute: any) =>
  ['oneToOne', 'manyToOne', 'morphOne', 'morphToOne'].includes(attribute.relation);

/** Join table order unless the populate sorts the targets, as the Knex engine does */
const joinRowsOrder = (
  joinTable: any,
  target: string | undefined,
  value: PopulateValue,
  ctx: FindContext
) => {
  const explicit = value.orderBy ?? value.sort;

  if (hasSort(explicit) && target) {
    return {
      [joinTargetKey(joinTable, tableOf(target, ctx))]: toRqbOrderBy(target, explicit, ctx),
    };
  }

  if (joinTable.orderBy) {
    return Object.fromEntries(
      Object.entries(joinTable.orderBy).map(([column, dir]) => [column, value.ordering ?? dir])
    );
  }

  return { id: 'asc' };
};

/**
 * A relation through a join column whose `on` filter depends on the owner rows (`on({ results })`,
 * like the `localizations` of i18n, which excludes the rows already loaded). The main query cannot
 * know those rows, so the targets come from a second query, as on the Knex engine.
 */
const filteredJoinColumnRelation = (
  attribute: any,
  name: string,
  value: PopulateValue,
  filters: ScopeFilters | undefined,
  ctx: FindContext
): PopulatePlan => {
  const target: string = attribute.target;
  const single = isSingle(attribute);
  const { name: joinColumn, referencedColumn, on } = attribute.joinColumn;
  const targetMeta = ctx.metadata.get(target);
  const referenced =
    Object.keys(targetMeta.attributes).find(
      (key) => columnName(targetMeta, key) === referencedColumn
    ) ?? referencedColumn;

  return {
    with: {},
    columns: [joinColumn],
    async apply(rows, results) {
      const values = [...new Set(rows.map((row) => row[joinColumn]).filter((v) => v != null))];

      const targets = values.length
        ? await findMany(
            target,
            {
              select: value.select != null ? [...castArray(value.select), referenced] : undefined,
              populate: value.populate,
              orderBy: value.orderBy ?? value.sort,
              where: {
                $and: [
                  { [referenced]: { $in: values } },
                  on({ populateValue: value, results }),
                  ...(value.where ? [value.where] : []),
                ],
              },
              filters,
            },
            ctx
          )
        : [];

      // the owner rows are raw and the targets mapped: compare `1` and `true` as the same value
      const keyOf = (v: unknown) => (typeof v === 'boolean' ? String(Number(v)) : String(v));
      const byValue = new Map<string, Row[]>();
      for (const row of targets) {
        const k = keyOf(row[referenced]);
        byValue.set(k, [...(byValue.get(k) ?? []), row]);
      }

      rows.forEach((row, i) => {
        const related = byValue.get(keyOf(row[joinColumn])) ?? [];
        if (value.count === true) {
          results[i][name] = { count: related.length };
        } else {
          results[i][name] = single ? (related[0] ?? null) : related;
        }
      });
    },
  };
};

/**
 * RQB `limit` / `offset`. SQLite and MySQL need a `LIMIT` with an `OFFSET`, so an offset without a
 * limit gets the largest one, as Knex does.
 */
const paging = (
  limit: number | null | undefined,
  offset: number | null | undefined,
  ctx: FindContext
) => {
  const hasLimit = limit != null && limit >= 0;
  if (!offset) {
    return hasLimit ? { limit } : {};
  }
  if (hasLimit || ctx.dialect === 'postgres') {
    return hasLimit ? { limit, offset } : { offset };
  }
  return { limit: Number.MAX_SAFE_INTEGER, offset };
};

/** Populates a relation whose rows the main query loads, possibly through join table rows */
const loadedRelation = (
  attribute: any,
  name: string,
  value: PopulateValue,
  filters: ScopeFilters | undefined,
  ctx: FindContext,
  /** The join table column of the target, when the relation goes through join rows */
  via?: { column: string; key?: string; orderBy: Row; where?: RqbFilter }
): PopulatePlan => {
  const key = relationKey(name);
  const target: string = attribute.target;
  const single = isSingle(attribute);
  const viaKey = via ? (via.key ?? relationKey(via.column)) : '';

  if (!via && typeof attribute.joinColumn?.on === 'function') {
    return filteredJoinColumnRelation(attribute, name, value, filters, ctx);
  }

  if (value.count === true) {
    const where = buildWhere(target, value.where, filters, ctx);
    const args = via
      ? {
          columns: { [via.column]: true },
          ...(where ? { where: { [viaKey]: where } } : {}),
        }
      : { columns: { id: true }, ...(where ? { where } : {}) };

    return {
      with: { [key]: args },
      columns: [],
      async apply(rows, results) {
        rows.forEach((row, i) => {
          const related = row[key];
          results[i][name] = { count: castArray(related ?? []).length };
        });
      },
    };
  }

  // Knex parity: a relation through a join column also selects the column it references
  const select =
    !via && attribute.joinColumn && value.select != null
      ? [...castArray(value.select), attribute.joinColumn.referencedColumn]
      : value.select;
  const plan = planFind(target, { ...value, select, filters }, ctx);

  if (via) {
    // limit / offset apply per owner, to its join rows
    const { where: targetWhere, limit, offset, ...targetArgs } = plan.args;
    const joinWhere = targetWhere ? { [viaKey]: targetWhere } : undefined;
    const viaWhere = [via.where, joinWhere].filter(Boolean) as RqbFilter[];

    return {
      with: {
        [key]: {
          columns: { id: true },
          orderBy: via.orderBy,
          ...paging(limit as number | undefined, offset as number | undefined, ctx),
          ...(viaWhere.length
            ? { where: viaWhere.length === 1 ? viaWhere[0] : { AND: viaWhere } }
            : {}),
          with: { [viaKey]: targetArgs },
        },
      },
      columns: [],
      async apply(rows, results) {
        const perOwner = rows.map((row) =>
          ((row[key] as Row[] | undefined) ?? [])
            .map((joinRow) => joinRow[viaKey] as Row | null)
            .filter((targetRow): targetRow is Row => targetRow != null)
        );
        const mapped = split(
          await plan.map(perOwner.flat()),
          perOwner.map((r) => r.length)
        );
        mapped.forEach((targets, i) => {
          results[i][name] = single ? (targets[0] ?? null) : targets;
        });
      },
    };
  }

  return {
    with: { [key]: plan.args },
    columns: attribute.joinColumn ? [attribute.joinColumn.name] : [],
    async apply(rows, results) {
      const perOwner = rows.map((row) => {
        const related = row[key] as Row | Row[] | null | undefined;
        if (related == null) return [];
        return Array.isArray(related) ? related : [related];
      });
      const mapped = split(
        await plan.map(perOwner.flat()),
        perOwner.map((r) => r.length)
      );
      mapped.forEach((targets, i) => {
        results[i][name] = single ? (targets[0] ?? null) : targets;
      });
    },
  };
};

/**
 * Loads polymorphic targets: `refs[i]` lists the `{ type, id }` targets of result `i`, in order.
 * One query per type, for every result of the level.
 */
const loadMorphTargets = async (
  refs: Array<Array<{ type: string; id: unknown }>>,
  value: PopulateValue,
  filters: ScopeFilters | undefined,
  ctx: FindContext
) => {
  const { on, ...typePopulate } = value;
  const allowed = isRecord(on) ? new Set(Object.keys(on)) : null;

  const idsByType = new Map<string, unknown[]>();
  for (const { type, id } of refs.flat()) {
    if (id == null || !type || (allowed && !allowed.has(type)) || !ctx.metadata.get(type)) {
      continue;
    }
    idsByType.set(type, [...(idsByType.get(type) ?? []), id]);
  }

  const byType = new Map<string, Record<string, Row>>();
  for (const [type, ids] of idsByType) {
    const typeValue = on?.[type];
    const params: PopulateValue =
      typeValue === true || typeValue == null ? typePopulate : typeValue;
    const rows = await findMany(
      type,
      {
        select: params.select ? [...castArray(params.select), 'id'] : undefined,
        populate: params.populate,
        where: {
          $and: [{ id: { $in: [...new Set(ids)] } }, ...(params.where ? [params.where] : [])],
        },
        filters,
      },
      ctx
    );
    byType.set(type, Object.fromEntries(rows.map((row) => [String(row.id), row])));
  }

  return refs.map((list) =>
    list.flatMap(({ type, id }) => {
      const row = byType.get(type)?.[String(id)];
      return row ? [{ row, type }] : [];
    })
  );
};

/** Dynamic zones and morphToMany: join rows by the main query, targets per type */
const morphToManyRelation = (
  attribute: any,
  name: string,
  value: PopulateValue,
  filters: ScopeFilters | undefined,
  ctx: FindContext
): PopulatePlan => {
  const key = relationKey(name);
  const { joinTable } = attribute;
  const { idColumn, typeColumn, typeField = '__type' } = joinTable.morphColumn;

  return {
    with: {
      [key]: {
        columns: { [idColumn.name]: true, [typeColumn.name]: true },
        orderBy: joinTable.orderBy ?? { id: 'asc' },
      },
    },
    columns: [],
    async apply(rows, results) {
      const refs = rows.map((row) =>
        ((row[key] as Row[] | undefined) ?? []).map((joinRow) => ({
          type: joinRow[typeColumn.name] as string,
          id: joinRow[idColumn.name],
        }))
      );

      if (value.count === true) {
        const allowed = isRecord(value.on) ? new Set(Object.keys(value.on)) : null;
        refs.forEach((list, i) => {
          results[i][name] = {
            count: list.filter((ref) => !allowed || allowed.has(ref.type)).length,
          };
        });
        return;
      }

      const targets = await loadMorphTargets(refs, value, filters, ctx);
      targets.forEach((list, i) => {
        results[i][name] = list.map(({ row, type }) => ({ ...row, [typeField]: type }));
      });
    },
  };
};

/** morphToOne: the morph columns are on the owner, targets per type */
const morphToOneRelation = (
  attribute: any,
  name: string,
  value: PopulateValue,
  filters: ScopeFilters | undefined,
  ctx: FindContext
): PopulatePlan => {
  const { idColumn, typeColumn, typeField = '__type' } = attribute.morphColumn;

  return {
    columns: [idColumn.name, typeColumn.name],
    async apply(rows, results) {
      const refs = rows.map((row) => {
        const id = row[idColumn.name];
        const type = row[typeColumn.name] as string;
        return id && type ? [{ type, id }] : [];
      });

      if (value.count === true) {
        const allowed = isRecord(value.on) ? new Set(Object.keys(value.on)) : null;
        refs.forEach((list, i) => {
          results[i][name] = {
            count: list.filter((ref) => !allowed || allowed.has(ref.type)).length,
          };
        });
        return;
      }

      const targets = await loadMorphTargets(refs, value, filters, ctx);
      targets.forEach((list, i) => {
        const [first] = list;
        results[i][name] = first ? { ...first.row, [typeField]: first.type } : null;
      });
    },
  };
};

/** Whether a populate `select` leaves out `column` */
const selectsWithout = (value: PopulateValue, column: string | undefined) => {
  const select = typeof value.select === 'string' ? [value.select] : value.select;
  return (
    column !== undefined &&
    Array.isArray(select) &&
    select.length > 0 &&
    !select.includes('*') &&
    !select.includes(column)
  );
};

const planPopulate = (
  meta: Meta,
  name: string,
  value: PopulateValue,
  filters: ScopeFilters | undefined,
  ctx: FindContext
): PopulatePlan => {
  const attribute = meta.attributes[name] as any;

  switch (attribute.relation) {
    case 'morphToOne':
      return morphToOneRelation(attribute, name, value, filters, ctx);
    case 'morphToMany':
      return morphToManyRelation(attribute, name, value, filters, ctx);
    case 'morphOne':
    case 'morphMany': {
      const morphAttribute = ctx.metadata.get(attribute.target).attributes[
        attribute.morphBy
      ] as any;
      if (morphAttribute?.joinTable) {
        const { joinTable } = morphAttribute;
        return loadedRelation(attribute, name, value, filters, ctx, {
          column: joinTable.joinColumn.name,
          orderBy: joinTable.orderBy ?? { id: 'asc' },
        });
      }
      if (selectsWithout(value, morphAttribute?.morphColumn?.idColumn?.name)) {
        // Knex parity: the Knex engine matches these rows to their owner by the morph id column,
        // so a `select` without it populates nothing. Publish, discard draft and clone rely on
        // that empty value to leave the links on the draft.
        const empty = attribute.relation === 'morphOne' ? null : [];
        return {
          columns: [],
          async apply(_rows, results) {
            results.forEach((result) => {
              result[name] = structuredClone(empty);
            });
          },
        };
      }
      return loadedRelation(attribute, name, { orderBy: { id: 'asc' }, ...value }, filters, ctx);
    }
    default: {
      if (attribute.joinTable) {
        const { joinTable } = attribute;
        return loadedRelation(attribute, name, value, filters, ctx, {
          column: joinTable.inverseJoinColumn.name,
          key: joinTargetKey(joinTable, tableOf(attribute.target, ctx)),
          orderBy: joinRowsOrder(joinTable, attribute.target, value, ctx),
        });
      }
      return loadedRelation(attribute, name, value, filters, ctx);
    }
  }
};

/* -------------------------------------------------------------------------------------------- */
/* find                                                                                          */
/* -------------------------------------------------------------------------------------------- */

/** Tables an RQB `with` joins, nested relations included */
const countTables = (withArgs: unknown): number =>
  isRecord(withArgs)
    ? Object.values(withArgs).reduce<number>(
        (total, value) => total + 1 + (isRecord(value) ? countTables(value.with) : 0),
        0
      )
    : 0;

/** Tables one RQB query may join on MySQL, which allows 61 per statement */
const MYSQL_TABLE_BUDGET = 50;

/**
 * MySQL joins at most 61 tables in a statement, and RQB loads every populated relation of a
 * level in one. Past a budget, the remaining relations are loaded by follow-up queries on the
 * ids of the rows, in groups that fit the budget too.
 */
const splitForMysql = (
  uid: string,
  populated: Array<{ name: string; value: PopulateValue; plan: PopulatePlan }>,
  filters: ScopeFilters | undefined,
  ctx: FindContext
): Array<{ name: string; plan: PopulatePlan }> => {
  if (ctx.dialect !== 'mysql') {
    return populated;
  }

  const groups: Array<typeof populated> = [[]];
  let used = 0;
  for (const entry of populated) {
    const tables = countTables(entry.plan.with);
    if (used > 0 && used + tables > MYSQL_TABLE_BUDGET) {
      groups.push([]);
      used = 0;
    }
    groups[groups.length - 1].push(entry);
    used += tables;
  }

  const [inline, ...deferred] = groups;
  return [
    ...inline,
    ...deferred.map((group) => ({
      name: group.map(({ name }) => name).join(','),
      plan: deferredPopulate(uid, group, filters, ctx),
    })),
  ];
};

/** Loads some populated relations with a follow-up query on the ids of the rows */
const deferredPopulate = (
  uid: string,
  group: Array<{ name: string; value: PopulateValue }>,
  filters: ScopeFilters | undefined,
  ctx: FindContext
): PopulatePlan => ({
  columns: ['id'],
  async apply(rows, results) {
    const ids = rows.map((row) => row.id).filter((id) => id != null);
    if (ids.length === 0) {
      return;
    }

    const loaded = await findMany(
      uid,
      {
        select: ['id'],
        where: { id: { $in: ids } },
        populate: Object.fromEntries(group.map(({ name, value }) => [name, value])),
        filters,
      },
      ctx
    );
    const byId = new Map(loaded.map((row) => [String(row.id), row]));

    rows.forEach((row, i) => {
      const source = byId.get(String(row.id));
      for (const { name } of group) {
        results[i][name] = source ? source[name] : undefined;
      }
    });
  },
});

export const planFind = (
  uid: string,
  params: FindParams & PopulateValue,
  ctx: FindContext
): FindPlan => {
  const meta = ctx.metadata.get(uid);
  const populate = normalizePopulate(meta, params.populate);

  const populated = splitForMysql(
    uid,
    Object.entries(populate).map(([name, value]) => ({
      name,
      value,
      plan: planPopulate(meta, name, value, params.filters, ctx),
    })),
    params.filters,
    ctx
  );

  const required = Object.keys(populate).length && meta.attributes.id ? ['id'] : [];
  const columns = selectColumns(meta, params.select, [
    ...required,
    ...populated.flatMap(({ plan }) => plan.columns),
  ]);

  const where = buildWhere(uid, params.where, params.filters, ctx, params._q);
  const sort = params.orderBy ?? params.sort;
  const orderBy = hasSort(sort) ? toRqbOrderBy(uid, sort, ctx) : undefined;

  const withArgs = Object.assign({}, ...populated.map(({ plan }) => plan.with ?? {}));

  const args: Row = {
    ...(columns ? { columns } : {}),
    ...(where ? { where } : {}),
    ...(orderBy ? { orderBy } : {}),
    ...paging(params.limit, params.offset, ctx),
    ...(Object.keys(withArgs).length ? { with: withArgs } : {}),
  };

  return {
    args,
    async map(rows, { mapResults = true } = {}) {
      const results = rows.map((row) =>
        mapResults
          ? (fromRow(meta, row) as Row)
          : Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith('@')))
      );

      for (const { plan } of populated) {
        await plan.apply(rows, results);
      }

      return results;
    },
  };
};

export const findMany = async (
  uid: string,
  params: FindParams,
  ctx: FindContext
): Promise<Row[]> => {
  const meta = ctx.metadata.get(uid);
  const plan = planFind(uid, params, ctx);
  const rows: Row[] = await ctx.db.query[meta.tableName].findMany(plan.args);

  return plan.map(rows);
};

export const findOne = async (
  uid: string,
  params: FindParams,
  ctx: FindContext
): Promise<Row | null> => {
  const [row] = await findMany(uid, { ...params, limit: 1 }, ctx);
  return row ?? null;
};

/** Number of rows matching `where`. Only selects ids; a SQL `count(*)` is a follow-up. */
export const count = async (
  uid: string,
  params: Pick<FindParams, 'where' | 'filters' | '_q'>,
  ctx: FindContext
): Promise<number> => {
  const meta = ctx.metadata.get(uid);
  const where = buildWhere(uid, params.where, params.filters, ctx, params._q);
  const rows: Row[] = await ctx.db.query[meta.tableName].findMany({
    columns: { id: true },
    ...(where ? { where } : {}),
  });

  return rows.length;
};
