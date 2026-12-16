import path from 'path';

import fse from 'fs-extra';

import { wrapStrapiMigration, wrapTransaction } from './common';
import { isStrapiMigration } from './define-migration';

import type { Context, MigrationResolver } from './common';

// TODO: check multiple commands in one sql statement
export const migrationResolver: MigrationResolver = ({ name, path: migrationPath, context }) => {
  const { db } = context;

  if (!migrationPath) {
    throw new Error(`Migration ${name} has no path`);
  }

  // if sql file run with knex raw
  if (migrationPath.match(/\.sql$/)) {
    const sql = fse.readFileSync(migrationPath, 'utf8');

    return {
      name,
      path: migrationPath,
      up: wrapTransaction(db)((knex) => knex.raw(sql)),
      async down() {
        throw new Error('Down migration is not supported for sql files');
      },
    };
  }

  // NOTE: we can add some ts register if we want to handle ts migration files at some point
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const required = require(migrationPath);
  // Compiled TypeScript migrations (`export default { up, down }` or `export default defineMigration(...)`)
  // expose the migration object on `default`; plain CommonJS files export it directly.
  const migration =
    isStrapiMigration(required?.default) || required?.default?.up ? required.default : required;

  if (isStrapiMigration(migration)) {
    const downHandler = migration.down;
    return {
      name,
      path: migrationPath,
      up: wrapStrapiMigration(db)(migration.up),
      down: downHandler
        ? wrapStrapiMigration(db)(downHandler)
        : async () => {
            throw new Error(`Migration ${name} does not define a down() handler`);
          },
    };
  }

  const downHandler = migration?.down;
  return {
    name,
    path: migrationPath,
    up: wrapTransaction(db)(migration.up),
    down:
      typeof downHandler === 'function'
        ? wrapTransaction(db)(downHandler)
        : async () => {
            throw new Error(`Migration ${name} does not define a down() handler`);
          },
  };
};

export const resolveMigrationFiles = (filepaths: string[], context: Context) => {
  return filepaths.map((filepath) => {
    const name = path.basename(filepath);
    return migrationResolver({ name, path: filepath, context });
  });
};
