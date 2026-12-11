'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Makes the statements that match a pattern fail, for a start that has to stop part way. The
 * statements run inside the start (the sync and the bootstrap), where a test has no hook of its
 * own, so the knex client is patched in `register`, before any of them. The pattern comes from a
 * file in the app's folder that the test writes before the restart (`failStatements` in
 * `../migration-app.ts`): a restart keeps the server's environment, so it cannot carry it.
 */

const CONTROL_FILE = 'fail-statements.json';

module.exports = {
  register({ strapi }) {
    const file = path.join(strapi.dirs.app.root, CONTROL_FILE);

    if (!fs.existsSync(file)) {
      return;
    }

    const { source, flags } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const pattern = new RegExp(source, flags);
    // The knex Strapi's database layer uses: it resolves from the repository root
    // eslint-disable-next-line import/no-extraneous-dependencies
    const Client = require('knex/lib/client');
    const original = Client.prototype.query;

    Client.prototype.query = function query(connection, queryParam) {
      const sql = typeof queryParam === 'string' ? queryParam : queryParam?.sql;

      if (typeof sql === 'string' && pattern.test(sql)) {
        return Promise.reject(new Error('injected stop'));
      }

      return original.call(this, connection, queryParam);
    };
  },
};
