'use strict';

/**
 * Puts the tables back as they were before a test (utils/db-reset.ts): `capture` copies the
 * tables written to since the last call, `restore` writes back the tables written to since
 * `capture`. The old suite rolled back a transaction around the test instead, which a server in
 * another process can't share.
 *
 * Writes are found from the SQL knex runs: a write names its table right after its verb. A
 * statement that is neither a read nor a write this can read marks every table.
 */

const READ_ONLY_STATEMENT =
  /^\s*(select|pragma|begin|commit|rollback|savepoint|release|show|explain)\b/i;
const WRITE_STATEMENT =
  /^\s*(?:insert(?:\s+or\s+\w+)?\s+into|update|delete\s+from|replace\s+into)\s+(?:[`"]?\w+[`"]?\.)?[`"]?(\w+)[`"]?/i;
const DELETE_STATEMENT = /^\s*(?:delete|replace|insert\s+or\s+replace)\b/i;
const CHANGED_ON_DELETE = /^(?:cascade|set null|set default)$/i;

const INSERT_CHUNK = 100;

const state = {
  /** Every table, parents before the tables whose foreign keys point to them. */
  tables: null,
  rows: new Map(),
  /** For each table, the tables whose foreign keys change their rows when one of it is deleted. */
  cascades: new Map(),
  dirty: new Set(),
  everyTableDirty: true,
  /** On MySQL, the JSON columns of each table. */
  jsonColumns: new Map(),
};

/** The tables, with those a delete in them changes through foreign keys, in insert order. */
const withCascades = (tables) => {
  const all = new Set();
  const visit = (table) => {
    if (all.has(table)) {
      return;
    }
    all.add(table);
    (state.cascades.get(table) ?? []).forEach(visit);
  };
  tables.forEach(visit);
  return state.tables.filter((table) => all.has(table));
};

const trackWrites = ({ sql }) => {
  if (typeof sql !== 'string' || READ_ONLY_STATEMENT.test(sql)) {
    return;
  }

  const match = WRITE_STATEMENT.exec(sql);

  if (!match) {
    state.everyTableDirty = true;
  } else if (DELETE_STATEMENT.test(sql)) {
    withCascades([match[1]]).forEach((table) => state.dirty.add(table));
  } else {
    state.dirty.add(match[1]);
  }
};

/** Kahn's order on the foreign keys between tables. A cycle keeps the inspector's order. */
const parentsFirst = (tables, references) => {
  const ordered = [];
  const placed = new Set();
  let remaining = [...tables];

  while (remaining.length > 0) {
    const ready = remaining.filter((table) =>
      (references.get(table) ?? []).every((parent) => parent === table || placed.has(parent))
    );
    (ready.length > 0 ? ready : [remaining[0]]).forEach((table) => {
      ordered.push(table);
      placed.add(table);
    });
    remaining = remaining.filter((table) => !placed.has(table));
  }

  return ordered;
};

const init = async (strapi) => {
  const inspector = strapi.db.dialect.schemaInspector;
  const tables = await inspector.getTables();
  const references = new Map();

  for (const table of tables) {
    for (const { referencedTable, onDelete } of await inspector.getForeignKeys(table)) {
      references.set(table, [...(references.get(table) ?? []), referencedTable]);
      if (referencedTable !== table && CHANGED_ON_DELETE.test(onDelete ?? '')) {
        state.cascades.set(referencedTable, [
          ...(state.cascades.get(referencedTable) ?? []),
          table,
        ]);
      }
    }
  }

  if (strapi.db.dialect.client === 'mysql') {
    for (const [table, columns] of await inspector.getBulkColumns(tables)) {
      const json = columns.filter(({ type }) => type === 'jsonb').map(({ name }) => name);
      state.jsonColumns.set(table, new Set(json));
    }
  }

  state.tables = parentsFirst(tables, references);
  strapi.db.connection.on('query', trackWrites);
};

const changedTables = () =>
  state.everyTableDirty ? state.tables : state.tables.filter((table) => state.dirty.has(table));

const clearChanges = () => {
  state.dirty.clear();
  state.everyTableDirty = false;
};

/**
 * mysql2 reads JSON columns parsed (`"a"` as `a`): they go back as JSON text. Strapi reads
 * Postgres jsonb as text, and SQLite has no JSON type.
 */
const toInsertable = (table, rows) => {
  const json = state.jsonColumns.get(table) ?? new Set();
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([column, value]) => [
        column,
        json.has(column) && value !== null ? JSON.stringify(value) : value,
      ])
    )
  );
};

module.exports = {
  actions: {
    async capture({ strapi }) {
      if (state.tables === null) {
        await init(strapi);
      }

      for (const table of changedTables()) {
        state.rows.set(table, toInsertable(table, await strapi.db.connection(table).select('*')));
      }
      clearChanges();
    },

    async restore({ strapi }) {
      if (state.tables === null) {
        throw new Error('db-reset: restore before any capture.');
      }

      // Emptying a table also empties or changes the tables whose foreign keys point to it.
      const tables = withCascades(changedTables());

      await strapi.db.connection.transaction(async (trx) => {
        for (const table of [...tables].reverse()) {
          await trx(table).del();
        }
        for (const table of tables) {
          const rows = state.rows.get(table) ?? [];
          for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
            await trx(table).insert(rows.slice(start, start + INSERT_CHUNK));
          }
        }
      });
      clearChanges();
    },
  },
};
