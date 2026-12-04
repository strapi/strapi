import type {
  ClientKind,
  ConnectionHandle,
  ExecuteOptions,
  PoolState,
  Query,
  QueryResult,
} from '../types';
import type { SqlDialect } from '../utils';

export interface DriverHooks {
  /** Runs on each new native connection (pragmas, session settings, search_path...). */
  onConnect?: (native: unknown, run: (sql: string) => Promise<unknown>) => Promise<void> | void;
  /** Logs each statement. */
  onQuery?: (sql: string, params: unknown[]) => void;
}

export interface Driver {
  client: ClientKind;
  /** Drizzle SQL dialect used to render statements. */
  sqlDialect: SqlDialect;
  /** Drizzle database on the whole pool. */
  drizzle: any;
  /** Native pool or database object (pg.Pool, mysql2 Pool, better-sqlite3 Database). */
  native: unknown;
  execute<TRow>(query: Query, options?: ExecuteOptions): Promise<QueryResult<TRow>>;
  acquire(): Promise<ConnectionHandle>;
  destroy(): Promise<void>;
  poolState(): PoolState;
}
