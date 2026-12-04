import type { Knex } from 'knex';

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

export type MigrationFn = (knex: Knex.Transaction, db: Database) => Promise<void>;

export type Migration = {
  name: string;
  up: MigrationFn;
  down: MigrationFn;
};

export const wrapTransaction = (db: Database) => (fn: MigrationFn) => () => {
  // On the Drizzle engine `trx` is a Knex transaction bridged onto the Drizzle one, so the
  // migration's Knex DDL and the `db.query()` calls it makes (rename handlers) share it
  return db.transaction(({ trx }) => Promise.resolve(fn(trx, db)));
};
