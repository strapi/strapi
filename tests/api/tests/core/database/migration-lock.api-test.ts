import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  databaseFromEnv,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

const client = databaseFromEnv().client;
const isPostgres = client === 'postgres';
const isMysql = client === 'mysql';
const describeOnLockableDb = describe.skipIf(!isPostgres && !isMysql);
const testOnPostgres = test.skipIf(!isPostgres);

describeOnLockableDb('Database migration concurrency lock', () => {
  let ctx: TestApp;

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'migration-lock', action, args);

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'db-migration-lock',
      scaffold(app) {
        scaffoldContentType(app, {
          displayName: 'lock-item',
          singularName: 'lock-item',
          pluralName: 'lock-items',
          attributes: {
            name: { type: 'string' },
          },
        });
        scaffoldServerScript(app, path.join(__dirname, 'server/migration-lock.js'));
      },
    });
  });

  afterAll(stopAllServers);

  test('serializes concurrent migration runs so a slow migration executes once', async () => {
    const result = await run<{ executions: number; maxActive: number }>(
      'serializeConcurrentMigrations',
      {
        migrationName: 'test::migration-lock-serialization',
        delayMs: 400,
      }
    );

    expect(result).toEqual({ executions: 1, maxActive: 1 });
  });

  test('rejects a concurrent lock attempt immediately when timeoutSeconds is 0', async () => {
    const result = await run<{
      secondRan: boolean;
      errorName: string | null;
      errorMessage: string | null;
    }>('rejectConcurrentLockWhenTimeoutZero', {
      lockName: 'strapi_migrations_timeout_zero_test',
    });

    expect(result.secondRan).toBe(false);
    expect(result.errorName).toBe('MigrationLockTimeoutError');
    expect(result.errorMessage).toMatch(/Timed out after 0s waiting/);
  });

  testOnPostgres(
    'allows CREATE INDEX CONCURRENTLY to complete without hanging while the migration lock is held',
    async () => {
      const result = await run<{ created: boolean; contenderRan: boolean }>(
        'createIndexConcurrentlyUnderLock',
        {
          tableName: 'lock_items',
          indexName: 'idx_lock_items_name_concurrent',
          columnName: 'name',
        }
      );

      expect(result).toEqual({ created: true, contenderRan: true });
    }
  );
});
