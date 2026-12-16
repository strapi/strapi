import { createCommand } from 'commander';
import chalk from 'chalk';

import type { StrapiCommand } from '../../types';
import { runAction } from '../../utils/helpers';
import { withDatabaseApp } from './utils';

export interface DbMigrateDownOptions {
  step?: string | number;
}

const parseStep = (raw: string | number | undefined): number => {
  if (raw === undefined) {
    return 1;
  }

  const parsed = typeof raw === 'number' ? raw : Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || String(parsed) !== String(raw).trim()) {
    throw new Error(`Invalid --step value "${raw}": expected a positive integer.`);
  }

  return parsed;
};

const action = async (options: DbMigrateDownOptions = {}) => {
  const step = parseStep(options.step);

  await withDatabaseApp(async (app) => {
    const reverted = await app.db.migrations.providers.user.down({ step });

    if (reverted.length === 0) {
      console.log(chalk.yellow('No executed user migrations to revert.'));
      return;
    }

    for (const migration of reverted) {
      console.log(chalk.green(`Reverted user migration: ${migration.name}`));
    }

    console.log(chalk.green(`Successfully reverted ${reverted.length} migration(s).`));
  });
};

/**
 * `$ strapi db:migrate:down`
 */
const command: StrapiCommand = () => {
  return createCommand('db:migrate:down')
    .description('Revert the last applied user database migration(s)')
    .option('--step <count>', 'Number of executed user migrations to revert', '1')
    .action(runAction('db:migrate:down', action));
};

export { action, command };
