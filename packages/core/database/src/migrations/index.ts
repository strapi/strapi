import { createUserMigrationProvider } from './users';
import { createInternalMigrationProvider } from './internal';
import { createMigrationFileBuilder } from './file-builder';

import type { MigrationDownOptions, MigrationProvider } from './common';
import type { Database } from '..';

export { defineMigration, isStrapiMigration, STRAPI_MIGRATION_VERSION } from './define-migration';
export type {
  MigrationColumnDefinition,
  MigrationColumnType,
  MigrationContext,
  MigrationDataClient,
  MigrationDialect,
  MigrationForeignKeyDefinition,
  MigrationIndexOptions,
  MigrationLogger,
  MigrationRawDefault,
  MigrationSchemaClient,
  MigrationTableBuilder,
  StrapiMigration,
  StrapiMigrationDefinition,
  StrapiMigrationHandler,
} from './define-migration';
export type {
  MigrationDownOptions,
  MigrationProvider,
  MigrationProviderStatus,
  MigrationsStatus,
  Migration,
} from './common';
export type { MigrationMeta } from './runner';
export type {
  AttributeRenamesOperation,
  BuiltMigrationFile,
  MigrationFileBuilder,
  MigrationFileFormat,
  MigrationFileOperation,
} from './file-builder';

export const createMigrationsProvider = (db: Database): MigrationProvider => {
  const userProvider = createUserMigrationProvider(db);
  const internalProvider = createInternalMigrationProvider(db);
  const providers = [userProvider, internalProvider];

  return {
    providers: {
      user: userProvider,
      internal: internalProvider,
    },
    createFileBuilder() {
      return createMigrationFileBuilder({ db });
    },
    async shouldRun() {
      const shouldRunResponses = await Promise.all(
        providers.map((provider) => provider.shouldRun())
      );

      return shouldRunResponses.some((shouldRun) => shouldRun);
    },
    async status() {
      const [user, internal] = await Promise.all([
        userProvider.status(),
        internalProvider.status(),
      ]);

      return {
        user,
        internal,
        hasPending: user.pending.length > 0 || internal.pending.length > 0,
      };
    },
    async up() {
      for (const provider of providers) {
        if (await provider.shouldRun()) {
          await provider.up();
        }
      }
    },
    async down(options?: MigrationDownOptions) {
      for (const provider of providers) {
        if (await provider.shouldRun()) {
          await provider.down(options);
        }
      }
    },
  };
};
