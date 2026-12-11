'use strict';

const path = require('node:path');

/**
 * What the stores file does with the migration's claim in the server: two starts contending for
 * it, and a post-sync start that waits for another one to finish. The plugin's own modules are
 * loaded from its build, by path: its package exports no such files.
 */

const migrationModule = (name) =>
  require(
    path.join(
      path.dirname(require.resolve('@strapi/plugin-end-users/package.json')),
      'dist',
      'server',
      'migration',
      `${name}.js`
    )
  );

/** The start that is waiting, and what it did, while the test looks at it */
const waiting = { announced: [], settled: false, restore: null, finished: null, second: null };

module.exports = {
  actions: {
    /** Only one of two starts gets the claim */
    async claimTwice({ strapi }) {
      const { claimMigration, releaseMigration } = migrationModule('record');
      const first = await claimMigration(strapi, 'start-a');
      const second = await claimMigration(strapi, 'start-b');

      await releaseMigration(strapi, 'start-a');

      return { first, second };
    },

    /**
     * Another start holds the claim and the migration is not finished as far as this one can tell:
     * a post-sync starts and has to wait. It is not awaited; `waitingStatus` looks at it.
     */
    async startWaitingStart({ strapi }) {
      const { readRecord, updateRecord } = migrationModule('record');
      const { runPostSync } = migrationModule('post-sync');

      waiting.finished = await readRecord(strapi);

      await updateRecord(strapi, {
        status: 'in-progress',
        claim: { by: 'other-start', until: new Date(Date.now() + 60_000).toISOString() },
      });

      waiting.announced = [];
      waiting.settled = false;

      const original = strapi.log.info;

      waiting.restore = () => {
        strapi.log.info = original;
      };
      strapi.log.info = (...args) => {
        waiting.announced.push(String(args[0]));

        return original.apply(strapi.log, args);
      };

      waiting.second = runPostSync(strapi).then(() => {
        waiting.settled = true;
      });

      return waiting.finished;
    },

    /**
     * Whether the waiting start has said so, once it has been refused the claim: that, not a pause,
     * is what shows it is held back. Waits for the message up to `timeout` ms.
     */
    async waitingStatus(_context, { timeout }) {
      const deadline = Date.now() + timeout;
      const said = () => waiting.announced.some((message) => message.includes('waiting for it'));

      while (!said() && Date.now() < deadline) {
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }

      return { announced: said(), settled: waiting.settled };
    },

    /** The other start finishes: the waiting one goes on and ends, and the record is read */
    async finishOtherStart({ strapi }) {
      const { readRecord, updateRecord } = migrationModule('record');

      waiting.restore?.();
      await updateRecord(strapi, { status: 'completed', claim: null });
      await waiting.second;

      return readRecord(strapi);
    },
  },
};
