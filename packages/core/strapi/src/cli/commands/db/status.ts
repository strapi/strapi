import { createCommand } from 'commander';
import chalk from 'chalk';

import type { StrapiCommand } from '../../types';
import { runAction } from '../../utils/helpers';
import { formatSchemaDiffLines, withDatabaseApp } from './utils';

export interface DbStatusOptions {
  diff?: boolean;
  json?: boolean;
}

const action = async (options: DbStatusOptions = {}) => {
  await withDatabaseApp(async (app) => {
    const [schemaStatus, migrationsStatus] = await Promise.all([
      app.db.schema.checkStatus({ includeDiff: Boolean(options.diff) }),
      app.db.migrations.status(),
    ]);

    const dbInfo = app.db.getInfo();
    const schemaSyncMode = app.db.config.settings.schemaSync ?? 'auto';

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            inSync: schemaStatus.inSync,
            database: dbInfo,
            schemaSync: schemaSyncMode,
            schema: {
              initialized: schemaStatus.schemaInitialized,
              changed: schemaStatus.schemaChanged,
              storedHash: schemaStatus.storedHash,
              currentHash: schemaStatus.currentHash,
            },
            migrations: migrationsStatus,
            ...(schemaStatus.diff ? { diff: schemaStatus.diff } : {}),
          },
          null,
          2
        )
      );
    } else {
      const target = dbInfo.displayName
        ? `${dbInfo.client} (${dbInfo.displayName})`
        : dbInfo.client;
      console.log(`Database: ${chalk.cyan(target)}`);
      console.log(`Boot schemaSync mode: ${chalk.cyan(schemaSyncMode)}`);

      if (!schemaStatus.schemaInitialized) {
        console.log(`Schema: ${chalk.yellow('Not initialized')}`);
      } else if (schemaStatus.schemaChanged) {
        console.log(`Schema: ${chalk.yellow('Out of sync (drifted)')}`);
      } else {
        console.log(`Schema: ${chalk.green('In sync')}`);
      }

      console.log(
        `User migrations: ${migrationsStatus.user.executed.length} applied, ${migrationsStatus.user.pending.length} pending`
      );
      for (const migration of migrationsStatus.user.pending) {
        console.log(`  - [pending] ${migration.name}`);
      }

      console.log(
        `Internal migrations: ${migrationsStatus.internal.executed.length} applied, ${migrationsStatus.internal.pending.length} pending`
      );
      for (const migration of migrationsStatus.internal.pending) {
        console.log(`  - [pending] ${migration.name}`);
      }

      if (schemaStatus.diff) {
        const diffLines = formatSchemaDiffLines(schemaStatus.diff);
        if (diffLines.length > 0) {
          console.log('Schema diff:');
          diffLines.forEach((line) => console.log(line));
        } else {
          console.log('Schema diff: no table or column differences detected.');
        }
      }

      if (!schemaStatus.inSync) {
        console.log('');
        if (migrationsStatus.hasPending) {
          console.log(`Run ${chalk.cyan('npx strapi db:migrate')} to apply pending migrations.`);
        }
        if (!schemaStatus.schemaInitialized || schemaStatus.schemaChanged) {
          console.log(
            `Run ${chalk.cyan('npx strapi db:push')} to synchronize the schema directly.`
          );
        }
      }
    }

    if (!schemaStatus.inSync) {
      process.exitCode = 1;
    }
  });
};

/**
 * `$ strapi db:status`
 */
const command: StrapiCommand = () => {
  return createCommand('db:status')
    .description('Inspect database schema sync state and pending migrations (read-only)')
    .option('--diff', 'Introspect the live database and display schema differences', false)
    .option('--json', 'Output status as JSON', false)
    .action(runAction('db:status', action));
};

export { action, command };
