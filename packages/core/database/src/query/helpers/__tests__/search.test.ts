import createKnex from 'knex';
import type { Knex } from 'knex';

import { applySearch } from '../search';

// Strapi maps its sqlite/mysql/postgres clients onto these knex clients
// (see src/connection.ts). We only compile queries here (`toSQL`), so no
// database driver is ever loaded.
const CLIENTS = {
  postgres: 'pg',
  mysql: 'mysql2',
  sqlite: 'better-sqlite3',
} as const;

describe('applySearch - LIKE pattern escaping', () => {
  const instances: Knex[] = [];

  const compile = (dialect: string, client: string, query: string) => {
    const knex = createKnex({ client, useNullAsDefault: true });
    instances.push(knex);

    const qb = knex('t');
    const ctx = {
      db: {
        dialect: { client: dialect },
        metadata: {
          get: () => ({
            attributes: { title: { type: 'string' } },
            columnToAttribute: { id: 'id', title: 'title' },
          }),
        },
      },
      qb: { aliasColumn: (column: string) => column },
      uid: 'api::article.article',
    } as unknown as Parameters<typeof applySearch>[2];

    applySearch(qb, query, ctx);

    return { sql: qb.toSQL().sql, bindings: qb.toSQL().bindings };
  };

  afterAll(async () => {
    await Promise.all(instances.map((knex) => knex.destroy().catch(() => {})));
  });

  describe.each(Object.entries(CLIENTS))('%s', (dialect, client) => {
    // Issue #29222: searching a_b must not match acb or a1b.
    test('escapes _ so it is not a single-character wildcard', () => {
      const { bindings } = compile(dialect, client, 'a_b');

      expect(bindings).toContain('%a\\_b%');
      expect(bindings).not.toContain('%a_b%');
    });

    test('escapes %, _ and \\ in the query', () => {
      const { bindings } = compile(dialect, client, '50%_a\\b');

      expect(bindings).toContain('%50\\%\\_a\\\\b%');
    });
  });
});
