/**
 * Writes to a model's own table with Drizzle's insert / update / delete builders.
 *
 * The data is the output of the entity manager's `processData`: attribute names (and join or
 * morph column names), with values already cast by `field.toDB`. Relations stored in join tables
 * are written separately, by the relation layer.
 *
 * Bulk updates and deletes select the matching ids with the relational query API first, so they
 * accept the same `where`, `filters` and `_q` as reads, then write by id.
 */
import { inArray } from 'drizzle-orm';
import { chunk, isPlainObject } from 'lodash';

import { toRow } from '../../query/helpers/transform';
import { buildWhere, type FindContext, type FindParams } from './find';

import type { DrizzleTables } from '../tables';
import type { Meta } from '../../metadata';

type Row = Record<string, unknown>;
type Id = number | string;

export interface WriteContext extends FindContext {
  tables: DrizzleTables;
}

/** Ids per statement for `WHERE id IN (...)`, below every dialect's parameter limit */
const ID_BATCH = 500;

const tableOf = (uid: string, ctx: WriteContext) => {
  const meta = ctx.metadata.get(uid);
  const table = ctx.tables[meta.tableName] as any;

  if (!table) {
    throw new Error(`No table for model ${uid}`);
  }

  return { meta, table };
};

/**
 * `toRow`, with JSON values serialised. `field.toDB` serialises the values it is given, but an
 * attribute default (`default: {}`) reaches the database as is: Knex wrote objects as JSON, while
 * a driver given an object writes `[object Object]` (MySQL rejects it) or a record.
 */
export const toWriteRow = (meta: Meta, data: Row): Row => {
  const encoded: Row = { ...data };
  for (const [key, value] of Object.entries(encoded)) {
    const attribute = meta.attributes[key];
    if (attribute?.type === 'json' && (isPlainObject(value) || Array.isArray(value))) {
      encoded[key] = JSON.stringify(value);
    }
  }
  return toRow(meta, encoded) as Row;
};

/** Inserts rows and returns their ids, in order */
export const insertRows = async (uid: string, rows: Row[], ctx: WriteContext): Promise<Id[]> => {
  if (rows.length === 0) {
    return [];
  }

  const { meta, table } = tableOf(uid, ctx);
  const values = rows.map((row) => toWriteRow(meta, row));

  if (ctx.dialect === 'mysql') {
    const inserted: Array<{ id: Id }> = await ctx.db.insert(table).values(values).$returningId();
    return inserted.map((row) => row.id);
  }

  const inserted: Array<{ id: Id }> = await ctx.db
    .insert(table)
    .values(values)
    .returning({ id: table.id });

  return inserted.map((row) => row.id);
};

/** Ids of the rows matching `where` / `filters` / `_q` */
export const findIds = async (
  uid: string,
  params: Pick<FindParams, 'where' | 'filters' | '_q'>,
  ctx: WriteContext
): Promise<Id[]> => {
  const { meta } = tableOf(uid, ctx);
  const where = buildWhere(uid, params.where, params.filters, ctx, params._q);
  const rows: Array<{ id: Id }> = await ctx.db.query[meta.tableName].findMany({
    columns: { id: true },
    ...(where ? { where } : {}),
  });

  return rows.map((row) => row.id);
};

/** Updates the rows with these ids; returns how many were matched */
export const updateRows = async (
  uid: string,
  ids: Id[],
  data: Row,
  ctx: WriteContext
): Promise<number> => {
  const { meta, table } = tableOf(uid, ctx);
  const values = toWriteRow(meta, data);

  if (ids.length === 0 || Object.keys(values ?? {}).length === 0) {
    return 0;
  }

  for (const batch of chunk(ids, ID_BATCH)) {
    await ctx.db.update(table).set(values).where(inArray(table.id, batch));
  }

  return ids.length;
};

/** Deletes the rows with these ids; returns how many were matched */
export const deleteRows = async (uid: string, ids: Id[], ctx: WriteContext): Promise<number> => {
  const { table } = tableOf(uid, ctx);

  for (const batch of chunk(ids, ID_BATCH)) {
    await ctx.db.delete(table).where(inArray(table.id, batch));
  }

  return ids.length;
};
