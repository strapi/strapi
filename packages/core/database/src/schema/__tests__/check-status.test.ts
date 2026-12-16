import path from 'node:path';
import os from 'node:os';

import fse from 'fs-extra';

import { Database, type SchemaSyncMode } from '../..';
import type { Model } from '../../types';

jest.mock('../../migrations/internal-migrations', () => ({
  internalMigrations: [],
}));

const articleModel = (extraAttrs: Model['attributes'] = {}): Model => ({
  uid: 'api::article.article',
  singularName: 'article',
  tableName: 'articles',
  attributes: {
    id: { type: 'increments' },
    title: { type: 'string' },
    ...extraAttrs,
  },
});

const createDb = (options: { migrationsDir: string; schemaSync?: SchemaSyncMode }) => {
  return new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    },
    settings: {
      forceMigration: true,
      runMigrations: true,
      schemaSync: options.schemaSync,
      migrations: { dir: options.migrationsDir },
    },
    logger: {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    },
  });
};

describe('schemaSync setting & read-only schema.checkStatus()', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-check-status-'));
  });

  afterEach(async () => {
    await fse.remove(tempDir);
  });

  it('validates database.settings.schemaSync values', async () => {
    for (const mode of ['auto', 'check', 'off'] as const) {
      const db = createDb({ migrationsDir: tempDir, schemaSync: mode });
      expect(db.config.settings.schemaSync).toBe(mode);
      await db.destroy();
    }

    expect(() =>
      createDb({ migrationsDir: tempDir, schemaSync: 'invalid' as SchemaSyncMode })
    ).toThrow(/Invalid database setting "schemaSync"/);
  });

  it('checks status without creating any tracking tables on an empty database', async () => {
    const db = createDb({
      migrationsDir: path.join(tempDir, 'nonexistent-dir'),
      schemaSync: 'check',
    });
    await db.init({ models: [articleModel()] });

    const status = await db.schema.checkStatus();

    expect(status.inSync).toBe(false);
    expect(status.schemaInitialized).toBe(false);
    expect(status.schemaChanged).toBe(true);
    expect(status.storedHash).toBeNull();
    expect(status.pendingMigrations).toEqual({ user: [], internal: [] });

    // Crucial: read-only check must not create tracking tables or the migrations folder
    expect(await db.connection.schema.hasTable('strapi_database_schema')).toBe(false);
    expect(await db.connection.schema.hasTable('strapi_migrations')).toBe(false);
    expect(await db.connection.schema.hasTable('strapi_migrations_internal')).toBe(false);
    expect(await fse.pathExists(path.join(tempDir, 'nonexistent-dir'))).toBe(false);

    await db.destroy();
  });

  it('reports inSync after sync() and detects pending user migrations and schema drift', async () => {
    const db = createDb({ migrationsDir: tempDir, schemaSync: 'check' });
    await db.init({ models: [articleModel()] });

    await db.schema.sync();

    const syncedStatus = await db.schema.checkStatus();
    expect(syncedStatus.inSync).toBe(true);
    expect(syncedStatus.schemaInitialized).toBe(true);
    expect(syncedStatus.schemaChanged).toBe(false);

    // Add a pending user migration file
    await fse.writeFile(
      path.join(tempDir, '001-add-note.js'),
      `module.exports = { async up() {}, async down() {} };`
    );

    const pendingStatus = await db.schema.checkStatus();
    expect(pendingStatus.inSync).toBe(false);
    expect(pendingStatus.pendingMigrations.user.map((m) => m.name)).toEqual(['001-add-note.js']);

    // Apply migration and introduce model drift without syncing
    await db.migrations.providers.user.up();
    const driftedDb = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      },
      settings: { migrations: { dir: tempDir } },
    });
    // Reuse the same live sqlite connection on a fresh schema provider with a new column
    await db.init({ models: [articleModel({ subtitle: { type: 'string' } })] });
    // Create a fresh schema provider view by rebuilding schema on the same db
    const dbAfterDrift = createDb({ migrationsDir: tempDir });
    await dbAfterDrift.init({ models: [articleModel()] });
    await dbAfterDrift.schema.sync();

    // Mutate stored hash to simulate schema drift and verify includeDiff
    await dbAfterDrift
      .getConnection('strapi_database_schema')
      .update({ hash: 'outdated-hash-value' });

    const driftStatus = await dbAfterDrift.schema.checkStatus({ includeDiff: true });
    expect(driftStatus.inSync).toBe(false);
    expect(driftStatus.schemaInitialized).toBe(true);
    expect(driftStatus.schemaChanged).toBe(true);
    expect(driftStatus.diff).toBeDefined();

    await db.destroy();
    await driftedDb.destroy();
    await dbAfterDrift.destroy();
  });
});
