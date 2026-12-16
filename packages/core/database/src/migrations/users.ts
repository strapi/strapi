import path from 'path';

import { discoverMigrationFiles } from './discover';
import { createMigrationRunner } from './runner';
import { resolveMigrationFiles } from './resolver';
import { createStorage } from './storage';
import { transformLogMessage } from './logger';

import type { MigrationDownOptions, UserMigrationProvider } from './common';
import type { Database } from '..';

export const createUserMigrationProvider = (db: Database): UserMigrationProvider => {
  const dir = db.config.settings.migrations.dir;

  const context = { db };

  const runner = createMigrationRunner({
    storage: createStorage({ db, tableName: 'strapi_migrations' }),
    withPhase: (phase, fn) => db.runInPhase(phase, fn),
    logger: {
      info(message) {
        db.logger.info(transformLogMessage('info', message));
      },
    },
    async getMigrations() {
      const filepaths = discoverMigrationFiles(path.resolve(dir));
      return resolveMigrationFiles(filepaths, context);
    },
  });

  return {
    async shouldRun() {
      const pendingMigrations = await runner.pending();
      return pendingMigrations.length > 0 && db.config?.settings?.runMigrations === true;
    },
    async status() {
      return runner.status();
    },
    async up() {
      return runner.up();
    },
    async down(options?: MigrationDownOptions) {
      return runner.down(options);
    },
  };
};
