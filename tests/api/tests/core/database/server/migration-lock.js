'use strict';

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

module.exports = {
  actions: {
    async serializeConcurrentMigrations({ strapi }, { migrationName, delayMs = 400 }) {
      let executions = 0;
      let active = 0;
      let maxActive = 0;

      strapi.db.migrations.providers.internal.register({
        name: migrationName,
        async up() {
          executions += 1;
          active += 1;
          maxActive = Math.max(maxActive, active);
          await sleep(delayMs);
          active -= 1;
        },
        down: () => Promise.resolve(),
      });

      const previousMigrationLock = strapi.db.config.settings.migrationLock;
      strapi.db.config.settings.migrationLock = true;
      try {
        await Promise.all([
          strapi.db.migrations.providers.internal.up(),
          strapi.db.migrations.providers.internal.up(),
        ]);
      } finally {
        strapi.db.config.settings.migrationLock = previousMigrationLock;
      }

      return { executions, maxActive };
    },

    async rejectConcurrentLockWhenTimeoutZero({ strapi }, { lockName }) {
      let secondRan = false;
      let errorName = null;
      let errorMessage = null;

      await strapi.db.dialect.withMigrationLock(lockName, async () => {
        try {
          await strapi.db.dialect.withMigrationLock(
            lockName,
            async () => {
              secondRan = true;
            },
            { timeoutSeconds: 0 }
          );
        } catch (err) {
          errorName = err instanceof Error ? err.name : null;
          errorMessage = err instanceof Error ? err.message : String(err);
        }
      });

      return { secondRan, errorName, errorMessage };
    },

    async createIndexConcurrentlyUnderLock({ strapi }, { tableName, indexName, columnName }) {
      let created = false;
      let contenderRan = false;

      // Start the primary lock holder and a concurrent contender polling the same lock.
      let releaseContender;
      const contenderStarted = new Promise((resolve) => {
        releaseContender = resolve;
      });

      const primary = strapi.db.dialect
        .withMigrationLock('strapi_migrations', async () => {
          // Signal the contender to start polling while the lock is held.
          releaseContender();
          await sleep(50);

          try {
            await strapi.db.connection.raw(
              `CREATE INDEX CONCURRENTLY "${indexName}" ON "${tableName}" ("${columnName}")`
            );

            const result = await strapi.db.connection.raw(
              `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = ? AND indexname = ?`,
              [tableName, indexName]
            );
            created = result.rows.length === 1;
          } finally {
            await strapi.db.connection.raw(`DROP INDEX CONCURRENTLY IF EXISTS "${indexName}"`);
          }
        })
        .finally(() => {
          releaseContender();
        });

      await contenderStarted;
      const contender = strapi.db.dialect.withMigrationLock(
        'strapi_migrations',
        async () => {
          contenderRan = true;
        },
        { timeoutSeconds: 15, pollIntervalMs: 50 }
      );

      await Promise.all([primary, contender]);

      return { created, contenderRan };
    },
  },
};
