import { createCommand } from 'commander';
import chalk from 'chalk';

import type { StrapiCommand } from '../../types';
import { runAction } from '../../utils/helpers';
import { withDatabaseApp } from './utils';

export interface DbPushOptions {
  force?: boolean;
  skipMigrations?: boolean;
}

const action = async (options: DbPushOptions = {}) => {
  await withDatabaseApp(async (app) => {
    if (app.config.get('environment') === 'production') {
      console.warn(
        chalk.yellow(
          'Warning: running `db:push` in production applies schema diffs directly. Prefer explicit migrations (`strapi db:migrate`) for reviewable production deployments.'
        )
      );
    }

    if (typeof options.force === 'boolean') {
      app.db.config.settings.forceMigration = options.force;
    }

    const status = await app.syncDatabase({
      skipMigrations: Boolean(options.skipMigrations),
    });

    if (status === 'CHANGED') {
      console.log(chalk.green('Database schema synchronized (changes applied).'));
    } else {
      console.log(chalk.green('Database schema is already up to date.'));
    }
  });
};

/**
 * `$ strapi db:push`
 */
const command: StrapiCommand = () => {
  return createCommand('db:push')
    .description('Synchronize the database schema directly with the current application models')
    .option(
      '--force',
      'Allow dropping removed tables, columns, and indexes (overrides forceMigration)'
    )
    .option('--no-force', 'Prevent dropping removed tables, columns, and indexes')
    .option('--skip-migrations', 'Skip running pending migrations before syncing the schema', false)
    .action(runAction('db:push', action));
};

export { action, command };
