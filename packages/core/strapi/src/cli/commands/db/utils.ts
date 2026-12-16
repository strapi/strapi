import type { Core } from '@strapi/types';
import type { SchemaSyncStatus } from '@strapi/database';

/**
 * Compiles the Strapi app, runs `register()` and `initDatabase()` without
 * running full server bootstrap or boot-time schema sync, invokes `fn(app)`,
 * and guarantees `app.destroy()` on exit.
 */
export const withDatabaseApp = async <T>(fn: (app: Core.Strapi) => Promise<T>): Promise<T> => {
  // Defer loading `@strapi/core` until a `db:*` command is actually invoked so
  // unrelated CLI commands keep fast startup times.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createStrapi, compileStrapi } = require('@strapi/core') as typeof import('@strapi/core');

  const appContext = await compileStrapi();
  const app = createStrapi(appContext);

  try {
    await app.register();
    await app.initDatabase();
    return await fn(app);
  } finally {
    await app.destroy();
  }
};

export const formatSchemaDiffLines = (diff: NonNullable<SchemaSyncStatus['diff']>): string[] => {
  const lines: string[] = [];

  for (const table of diff.tables.added) {
    lines.push(`  + table ${table.name}`);
  }

  for (const table of diff.tables.removed) {
    lines.push(`  - table ${table.name}`);
  }

  for (const table of diff.tables.updated) {
    const parts: string[] = [];

    if (table.columns.added.length > 0) {
      parts.push(
        `+${table.columns.added.length} col(s): ${table.columns.added.map((c) => c.name).join(', ')}`
      );
    }
    if (table.columns.updated.length > 0) {
      parts.push(
        `~${table.columns.updated.length} col(s): ${table.columns.updated.map((c) => c.name).join(', ')}`
      );
    }
    if (table.columns.removed.length > 0) {
      parts.push(
        `-${table.columns.removed.length} col(s): ${table.columns.removed.map((c) => c.name).join(', ')}`
      );
    }
    if (
      table.indexes.added.length > 0 ||
      table.indexes.removed.length > 0 ||
      table.indexes.updated.length > 0
    ) {
      parts.push(
        `indexes (+${table.indexes.added.length}/~${table.indexes.updated.length}/-${table.indexes.removed.length})`
      );
    }
    if (
      table.foreignKeys.added.length > 0 ||
      table.foreignKeys.removed.length > 0 ||
      table.foreignKeys.updated.length > 0
    ) {
      parts.push(
        `fks (+${table.foreignKeys.added.length}/~${table.foreignKeys.updated.length}/-${table.foreignKeys.removed.length})`
      );
    }

    lines.push(`  ~ table ${table.name}${parts.length > 0 ? ` (${parts.join('; ')})` : ''}`);
  }

  return lines;
};
