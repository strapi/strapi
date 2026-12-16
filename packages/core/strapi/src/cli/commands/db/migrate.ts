import { createCommand } from 'commander';
import chalk from 'chalk';

import type { StrapiCommand } from '../../types';
import { runAction } from '../../utils/helpers';
import { withDatabaseApp } from './utils';

export interface DbMigrateOptions {
  dryRun?: boolean;
}

const action = async (options: DbMigrateOptions = {}) => {
  await withDatabaseApp(async (app) => {
    const status = await app.db.migrations.status();

    if (!status.hasPending) {
      console.log(chalk.green('No pending migrations to run.'));
      return;
    }

    if (options.dryRun) {
      console.log(chalk.yellow('Dry run — the following migrations would be applied:'));
      for (const migration of status.user.pending) {
        console.log(`  - [user] ${migration.name}`);
      }
      for (const migration of status.internal.pending) {
        console.log(`  - [internal] ${migration.name}`);
      }
      return;
    }

    const appliedUser =
      status.user.pending.length > 0 ? await app.db.migrations.providers.user.up() : [];
    const appliedInternal =
      status.internal.pending.length > 0 ? await app.db.migrations.providers.internal.up() : [];

    for (const migration of appliedUser) {
      console.log(chalk.green(`Applied user migration: ${migration.name}`));
    }

    for (const migration of appliedInternal) {
      console.log(chalk.green(`Applied internal migration: ${migration.name}`));
    }

    const total = appliedUser.length + appliedInternal.length;
    console.log(chalk.green(`Successfully applied ${total} migration(s).`));
  });
};

/**
 * `$ strapi db:migrate`
 */
const command: StrapiCommand = () => {
  return createCommand('db:migrate')
    .description('Apply pending database migrations explicitly without starting the server')
    .option('--dry-run', 'List pending migrations without applying them', false)
    .action(runAction('db:migrate', action));
};

export { action, command };
