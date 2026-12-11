'use strict';

/**
 * Raw reads and writes of the database of a migration test, for what no route and no query of the
 * Document Service reaches: the tables of Users & Permissions and the staged ones, the store
 * record, the indexes of a renamed table, a bulk insert of users.
 *
 * The operations take a knex connection and plain JSON arguments. The same module serves two
 * callers: a server script (`actions`, which run on the connection of the running app) and the
 * runner in `migration-db-cli.js` (`operations`, on a connection of its own, for the moments the
 * server is down: a start that failed leaves its state in the database and nothing to ask).
 */

const { randomBytes } = require('node:crypto');

const kindOf = (db) => {
  const client = String(db.client.config.client);

  if (client.includes('pg')) {
    return 'pg';
  }

  return client.includes('mysql') ? 'mysql' : 'sqlite';
};

/** The rows of a raw query, which each driver wraps differently */
const rowsOf = (db, raw) => {
  const kind = kindOf(db);

  if (kind === 'pg') {
    return raw.rows;
  }

  return kind === 'mysql' ? raw[0] : raw;
};

const TABLE_QUERIES = {
  pg: 'select tablename as name from pg_tables where schemaname = current_schema()',
  mysql: 'select table_name as name from information_schema.tables where table_schema = database()',
  sqlite: "select name from sqlite_master where type = 'table'",
};

const INDEX_QUERIES = {
  pg: 'select indexname as name from pg_indexes where schemaname = current_schema() and tablename = ?',
  mysql:
    'select index_name as name from information_schema.statistics where table_schema = database() and table_name = ?',
  sqlite: 'pragma index_list(??)',
};

const STORE_KEYS = ['plugin_end-users_migration', 'plugin_end-users_migration-report'];
const MIGRATION_LOG_PREFIX = 'end-users-from-users-permissions';

/** A query on one table, from the JSON a test sends */
const build = (db, spec) => {
  let query = db(spec.table);

  if (spec.where) {
    query = query.where(spec.where);
  }

  for (const [column, values] of Object.entries(spec.whereIn ?? {})) {
    query = query.whereIn(column, values);
  }

  for (const [column, pattern] of Object.entries(spec.whereLike ?? {})) {
    query = query.where(column, 'like', pattern);
  }

  if (spec.whereNotNull) {
    query = query.whereNotNull(spec.whereNotNull);
  }

  return query;
};

const tableNames = async (db) =>
  rowsOf(db, await db.raw(TABLE_QUERIES[kindOf(db)])).map((row) => String(row.name));

const operations = {
  /** `pg`, `mysql` or `sqlite` */
  kind: (db) => kindOf(db),

  /** The tables whose name starts with the prefix (all of them without one), by name. Compared here: a LIKE would need escaping */
  async tables(db, { prefix = '' } = {}) {
    return (await tableNames(db)).filter((name) => name.startsWith(prefix)).sort();
  },

  hasTable: (db, { table }) => db.schema.hasTable(table),

  hasColumn: (db, { table, column }) => db.schema.hasColumn(table, column),

  /** The names of a table's indexes, whatever the database */
  async indexNames(db, { table }) {
    return rowsOf(db, await db.raw(INDEX_QUERIES[kindOf(db)], [table])).map((row) =>
      String(row.name)
    );
  },

  /** The rows of a table: `{ table, select?, where?, whereIn?, whereLike?, whereNotNull?, orderBy? }` */
  async rows(db, spec) {
    let query = build(db, spec);

    if (spec.orderBy) {
      query = query.orderBy(spec.orderBy);
    }

    return spec.select ? query.select(spec.select) : query.select();
  },

  async first(db, spec) {
    const row = await (spec.select ? build(db, spec).first(spec.select) : build(db, spec).first());

    return row ?? null;
  },

  pluck: (db, spec) => build(db, spec).pluck(spec.column),

  /** The number of rows, and 0 for a table that is not there */
  async count(db, spec) {
    if (!(await db.schema.hasTable(spec.table))) {
      return 0;
    }

    return Number((await build(db, spec).count({ c: '*' }).first())?.c);
  },

  /** The groups of rows that share the values of these columns */
  duplicates: (db, { table, columns }) =>
    db(table).select(columns).groupBy(columns).havingRaw('count(*) > 1'),

  async update(db, spec) {
    await build(db, spec).update(spec.set);
  },

  async insert(db, { table, rows }) {
    await db(table).insert(rows);
  },

  /** Merges a patch into the JSON of a store key (the migration record) */
  async patchStore(db, { key, patch }) {
    const row = await db('strapi_core_store_settings').where('key', key).first('value');

    await db('strapi_core_store_settings')
      .where('key', key)
      .update({ value: JSON.stringify({ ...JSON.parse(row.value), ...patch }) });
  },

  /** A store key written as the core store writes it, when the test needs one the plugin did not */
  async insertStore(db, { key, value }) {
    await db('strapi_core_store_settings').insert({
      key,
      type: 'object',
      environment: null,
      tag: null,
      value: JSON.stringify(value),
    });
  },

  async renameTable(db, { from, to }) {
    await db.schema.renameTable(from, to);
  },

  async dropTable(db, { table }) {
    await db.schema.dropTableIfExists(table);
  },

  /** A table of the project's own: `columns` maps a name to `integer` or `string` */
  async createTable(db, { table, columns }) {
    await db.schema.dropTableIfExists(table);
    await db.schema.createTable(table, (builder) => {
      for (const [name, type] of Object.entries(columns)) {
        builder[type](name);
      }
    });
  },

  /**
   * Forgets that a migration ever ran: both store keys, the internal migration log rows and every
   * staging table. The users, roles and tables of either plugin are left as they are.
   */
  async forgetMigration(db) {
    const tables = await tableNames(db);

    if (tables.includes('strapi_core_store_settings')) {
      await db('strapi_core_store_settings').whereIn('key', STORE_KEYS).del();
    }

    if (tables.includes('strapi_migrations_internal')) {
      await db('strapi_migrations_internal')
        .where('name', 'like', `${MIGRATION_LOG_PREFIX}%`)
        .del();
    }

    for (const table of tables.filter((name) => name.startsWith('eu_stg_'))) {
      await db.schema.dropTableIfExists(table);
    }
  },

  /**
   * Adds `total` users to a seeded Users & Permissions project, each like alice's row, with one
   * role link, and an avatar for every tenth. One hash serves all of them: hashing 100,000
   * passwords would be most of the run.
   */
  async addUsers(db, { total, aliceId, ownerType }) {
    const bcrypt = require('bcryptjs');
    const password = bcrypt.hashSync(randomBytes(12).toString('base64url'), 10);
    // SQLite refuses more than 500 rows in one insert (a compound select), and 1,000 is fine elsewhere
    const batch = kindOf(db) === 'sqlite' ? 500 : 1000;
    const row = await db('up_users').where({ id: aliceId }).first();
    // MySQL hands a JSON column back parsed, and the driver would spread an array into one value
    // per element, which is more values than columns
    const template = Object.fromEntries(
      Object.entries(row).map(([column, value]) => [
        column,
        value !== null &&
        typeof value === 'object' &&
        !(value instanceof Date) &&
        !Buffer.isBuffer(value)
          ? JSON.stringify(value)
          : value,
      ])
    );
    const roleLink = await db('up_users_role_lnk').where({ user_id: aliceId }).first();
    const mediaLink = await db('files_related_mph')
      .where({ related_id: aliceId, related_type: ownerType, field: 'avatar' })
      .first();
    const first = Number((await db('up_users').max({ m: 'id' }).first())?.m) + 1;

    for (let from = 0; from < total; from += batch) {
      const size = Math.min(batch, total - from);
      const users = [];
      const roles = [];
      const media = [];

      for (let offset = 0; offset < size; offset += 1) {
        const n = from + offset;
        const id = first + n;

        users.push({
          ...template,
          id,
          document_id: randomBytes(12).toString('hex'),
          username: `rehearsal-${n}`,
          email: `rehearsal-${n}@example.test`,
          password,
          provider: 'local',
          confirmed: true,
          blocked: false,
          company: `Company ${n % 500}`,
          confirmation_token: null,
          reset_password_token: null,
        });
        // The link rows keep their own ids out of the insert

        const { id: _roleLinkId, ...roleRest } = roleLink;

        roles.push({ ...roleRest, user_id: id });

        if (n % 10 === 0) {
          const { id: _mediaLinkId, ...mediaRest } = mediaLink;

          media.push({ ...mediaRest, related_id: id });
        }
      }

      await db('up_users').insert(users);

      await db('up_users_role_lnk').insert(roles);

      if (media.length > 0) {
        await db('files_related_mph').insert(media);
      }
    }

    if (kindOf(db) === 'pg') {
      await db.raw(
        "select setval(pg_get_serial_sequence('up_users', 'id'), (select max(id) from up_users))"
      );
    }
  },
};

module.exports = {
  operations,
  actions: Object.fromEntries(
    Object.entries(operations).map(([name, operation]) => [
      name,
      ({ strapi }, args) => operation(strapi.db.connection, args ?? {}),
    ])
  ),
};
