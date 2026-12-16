import type { SchemaSyncStatus } from '@strapi/database';

const MAX_LISTED_MIGRATIONS = 10;

const formatMigrationList = (names: string[]): string => {
  if (names.length <= MAX_LISTED_MIGRATIONS) {
    return names.join(', ');
  }

  const head = names.slice(0, MAX_LISTED_MIGRATIONS).join(', ');
  return `${head}, and ${names.length - MAX_LISTED_MIGRATIONS} more`;
};

export const formatSchemaOutOfSyncMessage = (status: SchemaSyncStatus): string => {
  const reasons: string[] = [];
  const actions: string[] = [];

  if (!status.schemaInitialized) {
    reasons.push(
      'Database schema has not been initialized yet (no snapshot found in "strapi_database_schema").'
    );
  } else if (status.schemaChanged) {
    const stored = status.storedHash ? status.storedHash.slice(0, 12) : 'none';
    const current = status.currentHash.slice(0, 12);
    reasons.push(
      `Stored database schema hash (${stored}) does not match the current application schema (${current}).`
    );
  }

  if (status.pendingMigrations.user.length > 0) {
    const names = status.pendingMigrations.user.map((m) => m.name);
    reasons.push(`${names.length} pending user migration(s): ${formatMigrationList(names)}.`);
  }

  if (status.pendingMigrations.internal.length > 0) {
    const names = status.pendingMigrations.internal.map((m) => m.name);
    reasons.push(`${names.length} pending internal migration(s): ${formatMigrationList(names)}.`);
  }

  const hasPendingMigrations =
    status.pendingMigrations.user.length > 0 || status.pendingMigrations.internal.length > 0;

  if (hasPendingMigrations) {
    actions.push('Apply pending migrations: npx strapi db:migrate');
  }

  if (!status.schemaInitialized || status.schemaChanged) {
    actions.push('Synchronize the schema directly: npx strapi db:push');
  }

  actions.push('Inspect schema and migration status: npx strapi db:status --diff');
  actions.push(
    'Or update database.settings.schemaSync ("auto" to sync on boot, "off" to skip boot checks).'
  );

  return [
    'Database schema is out of sync with the application models (database.settings.schemaSync is "check").',
    '',
    'Detected:',
    ...reasons.map((reason) => `  - ${reason}`),
    '',
    'Next steps:',
    ...actions.map((action) => `  - ${action}`),
  ].join('\n');
};

export class DatabaseSchemaOutOfSyncError extends Error {
  readonly status: SchemaSyncStatus;

  constructor(status: SchemaSyncStatus) {
    super(formatSchemaOutOfSyncMessage(status));
    this.name = 'DatabaseSchemaOutOfSyncError';
    this.status = status;
  }
}
