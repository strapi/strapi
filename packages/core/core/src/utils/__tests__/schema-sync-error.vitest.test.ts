import { describe, it, expect, vi } from 'vitest';
import type { SchemaSyncStatus } from '@strapi/database';

import { DatabaseSchemaOutOfSyncError, formatSchemaOutOfSyncMessage } from '../schema-sync-error';
import Strapi from '../../Strapi';

vi.mock('../../providers', () => ({
  providers: [],
}));

const makeStatus = (overrides: Partial<SchemaSyncStatus> = {}): SchemaSyncStatus => ({
  inSync: false,
  schemaInitialized: true,
  schemaChanged: false,
  storedHash: 'aaaaaaaaaaaa111111111111',
  currentHash: 'bbbbbbbbbbbb222222222222',
  pendingMigrations: {
    user: [],
    internal: [],
  },
  ...overrides,
});

describe('DatabaseSchemaOutOfSyncError', () => {
  it('formats actionable guidance for an uninitialized database', () => {
    const message = formatSchemaOutOfSyncMessage(
      makeStatus({
        schemaInitialized: false,
        schemaChanged: true,
        storedHash: null,
      })
    );

    expect(message).toContain('Database schema has not been initialized yet');
    expect(message).toContain('npx strapi db:push');
    expect(message).toContain('npx strapi db:status --diff');
    expect(message).toContain('database.settings.schemaSync');
  });

  it('lists pending user and internal migrations and recommends db:migrate', () => {
    const error = new DatabaseSchemaOutOfSyncError(
      makeStatus({
        schemaChanged: true,
        pendingMigrations: {
          user: [{ name: '2026.01.01.add-slug.js' }, { name: '2026.01.02.backfill.js' }],
          internal: [{ name: '5.0.0-01-internal' }],
        },
      })
    );

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('DatabaseSchemaOutOfSyncError');
    expect(error.message).toContain(
      '2 pending user migration(s): 2026.01.01.add-slug.js, 2026.01.02.backfill.js'
    );
    expect(error.message).toContain('1 pending internal migration(s): 5.0.0-01-internal');
    expect(error.message).toContain('Stored database schema hash (aaaaaaaaaaaa)');
    expect(error.message).toContain('npx strapi db:migrate');
    expect(error.message).toContain('npx strapi db:push');
  });

  it('truncates long pending migration lists', () => {
    const pendingUser = Array.from({ length: 12 }, (_, idx) => ({
      name: `00${idx + 1}-migration.js`,
    }));

    const message = formatSchemaOutOfSyncMessage(
      makeStatus({
        pendingMigrations: { user: pendingUser, internal: [] },
      })
    );

    expect(message).toContain('12 pending user migration(s)');
    expect(message).toContain('and 2 more');
  });
});

describe('Strapi.bootstrap() schemaSync mode dispatch', () => {
  const createStubStrapi = (schemaSync: 'auto' | 'check' | 'off') => {
    const db = {
      config: { settings: { schemaSync } },
      schema: {
        checkStatus: vi.fn(),
      },
    };
    const strapi = {
      EE: false,
      db,
      initDatabase: vi.fn().mockResolvedValue(undefined),
      syncDatabase: vi.fn().mockResolvedValue('UNCHANGED'),
      checkDatabaseSchema: vi.fn().mockResolvedValue({ inSync: true }),
      server: {
        initMiddlewares: vi.fn().mockResolvedValue(undefined),
        initRouting: vi.fn(),
      },
      contentAPI: {
        permissions: { registerActions: vi.fn().mockResolvedValue(undefined) },
      },
      runPluginsLifecycles: vi.fn().mockResolvedValue(undefined),
      runUserLifecycles: vi.fn().mockResolvedValue(undefined),
      hook: vi.fn(() => ({ call: vi.fn().mockResolvedValue(undefined) })),
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      config: { get: vi.fn() },
      get: vi.fn((name: string) => {
        if (name === 'content-structure') {
          return { getCleanedFile: vi.fn().mockResolvedValue(null) };
        }
        return undefined;
      }),
      apis: {},
      plugins: {},
      admin: { routes: {} },
    };
    return strapi;
  };

  it('runs syncDatabase() when schemaSync is "auto"', async () => {
    const strapi = createStubStrapi('auto');
    await Strapi.prototype.bootstrap.call(strapi);

    expect(strapi.initDatabase).toHaveBeenCalledTimes(1);
    expect(strapi.syncDatabase).toHaveBeenCalledTimes(1);
    expect(strapi.checkDatabaseSchema).not.toHaveBeenCalled();
  });

  it('runs checkDatabaseSchema() and skips syncDatabase() when schemaSync is "check"', async () => {
    const strapi = createStubStrapi('check');
    await Strapi.prototype.bootstrap.call(strapi);

    expect(strapi.initDatabase).toHaveBeenCalledTimes(1);
    expect(strapi.checkDatabaseSchema).toHaveBeenCalledTimes(1);
    expect(strapi.syncDatabase).not.toHaveBeenCalled();
  });

  it('skips both syncDatabase() and checkDatabaseSchema() when schemaSync is "off"', async () => {
    const strapi = createStubStrapi('off');
    await Strapi.prototype.bootstrap.call(strapi);

    expect(strapi.initDatabase).toHaveBeenCalledTimes(1);
    expect(strapi.syncDatabase).not.toHaveBeenCalled();
    expect(strapi.checkDatabaseSchema).not.toHaveBeenCalled();
  });

  it('throws DatabaseSchemaOutOfSyncError from checkDatabaseSchema() when out of sync', async () => {
    const strapi = createStubStrapi('check');
    strapi.db.schema.checkStatus.mockResolvedValue(
      makeStatus({ inSync: false, schemaInitialized: false, schemaChanged: true })
    );

    await expect(Strapi.prototype.checkDatabaseSchema.call(strapi)).rejects.toBeInstanceOf(
      DatabaseSchemaOutOfSyncError
    );
  });
});
