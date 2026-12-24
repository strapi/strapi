import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  databaseName,
  runInServer,
  scaffoldServerScript,
  type App,
  type Database,
  type Server,
} from '@strapi/tests-shared';

const run = promisify(execFile);

export type Row = Record<string, any>;

/** A query on one table, as `server/migration-db.js` builds it */
export interface TableQuery {
  table: string;
  select?: string[];
  where?: Row;
  whereIn?: Record<string, unknown[]>;
  /** `{ identifier: 'migrated-provider-link:%' }` */
  whereLike?: Record<string, string>;
  whereNotNull?: string;
  orderBy?: string;
}

export interface MigrationDbTarget {
  app: App;
  server: Server;
  database: Database;
}

const SCRIPT = 'migration-db';

/** Copy the server script of the raw database reads into the app */
export const scaffoldMigrationDb = (app: App) => {
  scaffoldServerScript(app, path.join(__dirname, 'server', `${SCRIPT}.js`));
};

const isUp = async (server: Server) => {
  try {
    return (await fetch(`${server.url}/_health`)).status === 204;
  } catch {
    return false;
  }
};

/** A knex config for the app's database, for the moments no server runs on it */
const connectionOf = ({ app, database }: MigrationDbTarget) => {
  if (database.client === 'sqlite') {
    return {
      client: 'better-sqlite3',
      connection: { filename: app.dbFile },
      useNullAsDefault: true,
    };
  }

  return {
    client: database.client === 'postgres' ? 'pg' : 'mysql2',
    connection: {
      host: database.host,
      port: database.port,
      user: database.user,
      password: database.password,
      database: databaseName(app),
    },
  };
};

/**
 * One operation of `server/migration-db.js`: in the running server, on its own connection, or, when
 * the server is down, in a process of its own on the same database. A start that failed leaves
 * its state in the database and nobody to ask for it.
 */
const operation = async <T>(
  target: MigrationDbTarget,
  op: string,
  args: unknown = {}
): Promise<T> => {
  if (await isUp(target.server)) {
    return runInServer<T>(target.server, SCRIPT, op, args);
  }

  const { stdout } = await run(process.execPath, [
    path.join(__dirname, 'server', 'migration-db-cli.js'),
    JSON.stringify({ connection: connectionOf(target), op, args }),
  ]);
  const answer = JSON.parse(stdout) as { result?: T; error?: { name: string; message: string } };

  if (answer.error) {
    throw new Error(`${op}: ${answer.error.name}: ${answer.error.message}`);
  }

  return answer.result as T;
};

/** Raw reads and writes of the app's database, whether or not its server is up */
export const migrationDb = (target: MigrationDbTarget) => ({
  /** `pg`, `mysql` or `sqlite` */
  kind: () => operation<'pg' | 'mysql' | 'sqlite'>(target, 'kind'),
  /** The tables whose name starts with `prefix` (all of them without one), sorted */
  tables: (prefix = '') => operation<string[]>(target, 'tables', { prefix }),
  hasTable: (table: string) => operation<boolean>(target, 'hasTable', { table }),
  hasColumn: (table: string, column: string) =>
    operation<boolean>(target, 'hasColumn', { table, column }),
  indexNames: (table: string) => operation<string[]>(target, 'indexNames', { table }),
  rows: (query: TableQuery) => operation<Row[]>(target, 'rows', query),
  /** The first row, or `undefined` */
  first: async (query: TableQuery) =>
    (await operation<Row | null>(target, 'first', query)) ?? undefined,
  pluck: <T = unknown>(query: TableQuery, column: string) =>
    operation<T[]>(target, 'pluck', { ...query, column }),
  /** The number of rows; 0 for a table that is not there */
  count: (table: string, query: Omit<TableQuery, 'table'> = {}) =>
    operation<number>(target, 'count', { ...query, table }),
  duplicates: (table: string, columns: string[]) =>
    operation<Row[]>(target, 'duplicates', { table, columns }),
  update: (table: string, query: Omit<TableQuery, 'table'>, set: Row) =>
    operation<void>(target, 'update', { ...query, table, set }),
  insert: (table: string, rows: Row[]) => operation<void>(target, 'insert', { table, rows }),
  /** Merges a patch into the JSON of a store key */
  patchStore: (key: string, patch: Row) => operation<void>(target, 'patchStore', { key, patch }),
  insertStore: (key: string, value: unknown) =>
    operation<void>(target, 'insertStore', { key, value }),
  renameTable: (from: string, to: string) => operation<void>(target, 'renameTable', { from, to }),
  dropTable: (table: string) => operation<void>(target, 'dropTable', { table }),
  /** A table of the project's own: each column is `integer` or `string` */
  createTable: (table: string, columns: Record<string, 'integer' | 'string'>) =>
    operation<void>(target, 'createTable', { table, columns }),
  /** Both store keys, the internal migration log rows and the staging tables */
  forgetMigration: () => operation<void>(target, 'forgetMigration'),
  /** Adds users to a seeded Users & Permissions project, like alice's row */
  addUsers: (args: { total: number; aliceId: number; ownerType: string }) =>
    operation<void>(target, 'addUsers', args),
});

export type MigrationDb = ReturnType<typeof migrationDb>;
