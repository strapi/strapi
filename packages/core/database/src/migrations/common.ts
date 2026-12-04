import type { Transaction } from '../connection';

import type { Database } from '..';
import type { MigrationFileBuilder } from './file-builder';

export interface UserMigrationProvider {
  shouldRun(): Promise<boolean>;
  up(): Promise<void>;
  down(): Promise<void>;
}

export interface InternalMigrationProvider {
  register(migration: Migration): void;
  shouldRun(): Promise<boolean>;
  up(): Promise<void>;
  down(): Promise<void>;
}
export interface MigrationProvider {
  providers: { internal: InternalMigrationProvider };
  createFileBuilder(): MigrationFileBuilder;
  shouldRun(): Promise<boolean>;
  up(): Promise<void>;
  down(): Promise<void>;
}

export type Context = { db: Database };

export type MigrationResolverParams = {
  name: string;
  path?: string;
  context: Context;
};

export type MigrationRunnerFn = () => Promise<void> | Promise<Promise<void>>;

export type MigrationResolver = (params: MigrationResolverParams) => {
  name: string;
  path?: string;
  up: MigrationRunnerFn;
  down: MigrationRunnerFn;
};

/**
 * A migration step. `trx` is the migration's transaction: run SQL with `trx.execute(sql`...`)` or
 * write Drizzle queries with `trx.drizzle`.
 */
export type MigrationFn = (trx: Transaction, db: Database) => Promise<void>;

export type Migration = {
  name: string;
  up: MigrationFn;
  down: MigrationFn;
};

export const wrapTransaction = (db: Database) => (fn: MigrationFn) => () => {
  return db.transaction(({ trx }) => Promise.resolve(fn(trx, db)));
};
