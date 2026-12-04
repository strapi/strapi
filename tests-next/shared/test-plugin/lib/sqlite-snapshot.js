'use strict';

/**
 * SQLite snapshot and restore for the test plugin (CMS-1943 spike, CMS-1950):
 *
 * - snapshot: `VACUUM INTO` a file next to the DB, from the running server. Take it after the
 *   seed and the role logins, so the admin sessions it holds keep every token valid.
 * - restore (about 20 ms): copy every table back from the snapshot through the live connection
 *   (`ATTACH` + `DELETE`/`INSERT`). Same schema only: specs that change the schema aren't
 *   supported yet.
 */

const fs = require('node:fs');
const path = require('node:path');

const constants = require('../constants.json');

/** @param {any} strapi */
const paths = (strapi) => {
  const dbFile = strapi.config.get('database.connection.connection.filename');
  const dir = path.dirname(dbFile);
  return {
    dbFile,
    snapshot: path.join(dir, constants.sqliteSnapshotFile),
  };
};

// The plugin has no dependencies, so no `sql` tag from @strapi/database: the file path and the
// table names (read from sqlite_master) are quoted here.
/** @param {string} value */
const quoteString = (value) => `'${value.replaceAll("'", "''")}'`;
/** @param {string} name */
const quoteIdentifier = (name) => `"${name.replaceAll('"', '""')}"`;

/** @param {any} strapi */
const isSqlite = (strapi) =>
  ['sqlite', 'better-sqlite3'].includes(strapi.config.get('database.connection.client'));

/** @param {any} strapi */
const snapshot = async (strapi) => {
  const { snapshot: file } = paths(strapi);
  fs.rmSync(file, { force: true });
  await strapi.db.connection.execute(`VACUUM INTO ${quoteString(file)}`);
};

/** @param {any} strapi */
const hasSnapshot = (strapi) => fs.existsSync(paths(strapi).snapshot);

/** @param {any} strapi */
const restoreSql = async (strapi) => {
  const { snapshot: file } = paths(strapi);
  const { connection } = strapi.db;
  const run = (/** @type {string} */ statement) => connection.execute(statement);

  // Foreign keys can't be toggled inside a transaction, and ATTACH needs the single SQLite
  // connection, so both run around it on the same connection. Whatever throws, foreign keys
  // come back on first: the worker keeps this connection.
  let attached = false;
  try {
    await run('PRAGMA foreign_keys = OFF');
    await run(`ATTACH DATABASE ${quoteString(file)} AS snapshot`);
    attached = true;
    /** @type {{ rows: Array<{ name: string }> }} */
    const { rows: tables } = await run(
      "SELECT name FROM snapshot.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    );
    const trx = await connection.transaction();
    try {
      for (const { name } of tables) {
        const table = quoteIdentifier(name);
        await trx.execute(`DELETE FROM main.${table}`);
        await trx.execute(`INSERT INTO main.${table} SELECT * FROM snapshot.${table}`);
      }
      await trx.execute('DELETE FROM main.sqlite_sequence');
      await trx.execute('INSERT INTO main.sqlite_sequence SELECT * FROM snapshot.sqlite_sequence');
      await trx.commit();
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  } finally {
    try {
      await run('PRAGMA foreign_keys = ON');
    } finally {
      if (attached) {
        await run('DETACH DATABASE snapshot');
      }
    }
  }
};

module.exports = {
  hasSnapshot,
  isSqlite,
  restoreSql,
  snapshot,
};
