'use strict';

/**
 * Runs one operation of `migration-db.js` on a connection of its own, for the moments no server
 * runs on the app's database. `node migration-db-cli.js '<json>'`, where the JSON is
 * `{ connection, op, args }` (a knex config) and the answer, on stdout, is `{ result }` or `{ error }`.
 * Knex resolves from the repository root, so the test workspace needs no dependency for it.
 */

// Not a dependency of the test workspace: it resolves from the repository root, where Strapi's is
// eslint-disable-next-line import/no-extraneous-dependencies
const knex = require('knex');

const { operations } = require('./migration-db');

const main = async () => {
  const { connection, op, args } = JSON.parse(process.argv[2]);
  const db = knex(connection);

  try {
    const result = await operations[op](db, args ?? {});

    process.stdout.write(JSON.stringify({ result: result ?? null }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: { name: error.name, message: error.message } }));
  } finally {
    await db.destroy();
  }
};

main();
