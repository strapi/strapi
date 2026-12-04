import type { Database } from '../index';
import type { Executor } from '../connection';
import * as ddl from '../schema/ddl';
import type { Column, ForeignKey, Index } from '../schema/types';
import { equals, raw, sql } from '../utils/sql';

type Row = Record<string, unknown>;

/** `'id'` → increments, `['title', 'string']` → a column of that type, or a full column */
export type ColumnSpec = string | [name: string, type: string, args?: unknown[]] | Column;

const toColumn = (spec: ColumnSpec): Column => {
  if (typeof spec === 'string') {
    return { name: spec, type: 'increments' };
  }
  if (Array.isArray(spec)) {
    const [name, type, args] = spec;
    return { name, type, args };
  }
  return spec;
};

/**
 * Plain SQL helpers for tests that need to set up or inspect tables outside of the models.
 * Every helper runs on `executor` (a transaction), or on the connection pool.
 */
export const createTestSql = (db: Database, executor: Executor = db.connection) => ({
  /** A statement with knex-style `??` (identifier) and `?` (value) placeholders */
  async raw<T = Row>(text: string, bindings: unknown[] = []) {
    return (await executor.execute<T>(raw(text, bindings))).rows;
  },

  async createTable(
    name: string,
    columns: ColumnSpec[],
    indexes: Index[] = [],
    foreignKeys: ForeignKey[] = []
  ) {
    const inlineForeignKeys = db.connection.client === 'sqlite';
    await ddl.runAll(
      executor,
      ddl.createTable(
        db,
        { name, columns: columns.map(toColumn), indexes, foreignKeys },
        { inlineForeignKeys }
      )
    );
    if (!inlineForeignKeys) {
      for (const foreignKey of foreignKeys) {
        await executor.execute(ddl.addForeignKey(db, name, foreignKey));
      }
    }
  },

  async dropTable(name: string, { ifExists = false } = {}) {
    if (ifExists && !(await ddl.hasTable(db, name, executor))) {
      return;
    }
    await executor.execute(ddl.dropTable(db, name));
  },

  async addColumn(table: string, column: ColumnSpec) {
    await executor.execute(ddl.addColumn(db, table, toColumn(column)));
  },

  async createIndex(table: string, index: Index) {
    await ddl.runAll(executor, ddl.createIndex(db, table, index));
  },

  hasTable(name: string) {
    return ddl.hasTable(db, name, executor);
  },

  hasColumn(table: string, column: string) {
    return ddl.hasColumn(db, table, column, executor);
  },

  async insert(table: string, rows: Row | Row[]) {
    const list = Array.isArray(rows) ? rows : [rows];
    for (const row of list) {
      const columns = Object.keys(row);
      await executor.execute(
        sql`insert into ${db.table(table)} (${sql.join(
          columns.map((column) => sql.identifier(column)),
          sql`, `
        )}) values (${sql.join(
          columns.map((column) => sql`${row[column] ?? null}`),
          sql`, `
        )})`
      );
    }
  },

  /** Rows of `table`, ordered by `orderBy` (the first selected column by default) */
  async select<T = Row>(
    table: string,
    columns: string[] = ['*'],
    where: Row = {},
    orderBy?: string
  ) {
    const list = columns.map((column) => (column === '*' ? sql.raw('*') : sql.identifier(column)));
    return (
      await executor.execute<T>(
        sql`select ${sql.join(list, sql`, `)} from ${db.table(table)} where ${equals(
          where
        )} order by ${orderBy ? sql.identifier(orderBy) : sql.raw('1')}`
      )
    ).rows;
  },
});
