import type { Knex } from 'knex';

import type { Database } from '..';
import type { MigrationFileBuilder } from './file-builder';
import type { MigrationMeta } from './runner';
import type { StrapiMigrationHandler } from './define-migration';
import { createMigrationContext } from './context';

export interface MigrationProviderStatus {
  tableExists: boolean;
  executed: string[];
  pending: MigrationMeta[];
}

export interface MigrationDownOptions {
  step?: number;
}

export interface MigrationsStatus {
  user: MigrationProviderStatus;
  internal: MigrationProviderStatus;
  hasPending: boolean;
}

export interface UserMigrationProvider {
  shouldRun(): Promise<boolean>;
  status(): Promise<MigrationProviderStatus>;
  up(): Promise<MigrationMeta[]>;
  down(options?: MigrationDownOptions): Promise<MigrationMeta[]>;
}

export interface InternalMigrationProvider {
  register(migration: Migration): void;
  shouldRun(): Promise<boolean>;
  status(): Promise<MigrationProviderStatus>;
  up(): Promise<MigrationMeta[]>;
  down(options?: MigrationDownOptions): Promise<MigrationMeta[]>;
}

export interface MigrationProvider {
  providers: {
    user: UserMigrationProvider;
    internal: InternalMigrationProvider;
  };
  createFileBuilder(): MigrationFileBuilder;
  shouldRun(): Promise<boolean>;
  status(): Promise<MigrationsStatus>;
  up(): Promise<void>;
  down(options?: MigrationDownOptions): Promise<void>;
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
  return db.transaction(({ trx }) => Promise.resolve(fn(trx, db)));
};

export const wrapStrapiMigration = (db: Database) => (fn: StrapiMigrationHandler) => () => {
  return db.transaction(({ trx }) => Promise.resolve(fn(createMigrationContext(db, trx))));
};
