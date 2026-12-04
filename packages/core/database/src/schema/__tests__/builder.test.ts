import { PgDialect } from 'drizzle-orm/pg-core';

import { Database } from '../..';
import { renderQuery } from '../../connection/utils';
import type { Query } from '../../connection';
import createSchemaBuilder from '../builder';

const pgDialect = new PgDialect();

/**
 * A postgres database stub: statements run in `db.transaction` are rendered and recorded in
 * `statements`, in order.
 */
const createDb = ({
  schemaName,
  getForeignKeys = async () => [],
}: { schemaName?: string; getForeignKeys?: () => Promise<unknown[]> } = {}) => {
  const statements: string[] = [];
  const trx = {
    execute: jest.fn(async (query: Query) => {
      statements.push(renderQuery(pgDialect, query).sql);
      return { rows: [], affectedRows: 0 };
    }),
  };

  const db = {
    config: {
      settings: { forceMigration: true },
      connection: { client: 'postgres' },
    },
    transaction: jest.fn(async (handler) => handler({ trx })),
    dialect: {
      client: 'postgres',
      startSchemaUpdate: jest.fn(),
      endSchemaUpdate: jest.fn(),
      schemaInspector: {
        getIndexes: jest.fn(async () => []),
        getForeignKeys: jest.fn(getForeignKeys),
      },
    },
    getSchemaName: jest.fn(() => schemaName),
  } as any;
  // qualifies table names with the schema, as the real database does
  db.table = (name: string) => Database.prototype.table.call(db, name);

  return { db, statements };
};

const dropConstraint = (table: string, name: string) =>
  `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS "${name}"`;

describe('schema builder', () => {
  it('drops PostgreSQL foreign keys before tables without using CASCADE', async () => {
    const { db, statements } = createDb();
    const schema = {
      tables: [
        {
          name: 'articles',
          foreignKeys: [{ name: 'articles_author_id_fk', columns: ['author_id'] }],
        },
      ],
    };

    await createSchemaBuilder(db).dropSchema(schema as any);

    expect(statements).toEqual([
      dropConstraint('"articles"', 'articles_author_id_fk'),
      'drop table if exists "articles"',
    ]);
    expect(statements.join('\n')).not.toMatch(/CASCADE/i);
  });

  it('drops a surviving table foreign key before it drops a removed table', async () => {
    const { db, statements } = createDb();
    const schemaDiff = {
      tables: {
        added: [],
        removed: [{ name: 'old_articles', foreignKeys: [] }],
        updated: [
          {
            name: 'articles',
            columns: { added: [], removed: [], updated: [], unchanged: [] },
            indexes: { added: [], removed: [], updated: [], unchanged: [] },
            foreignKeys: {
              added: [],
              removed: [{ name: 'articles_author_id_fk', columns: ['author_id'] }],
              updated: [],
              unchanged: [],
            },
          },
        ],
        unchanged: [],
      },
    };

    await createSchemaBuilder(db).updateSchema(schemaDiff as any);

    const constraint = statements.indexOf(dropConstraint('"articles"', 'articles_author_id_fk'));
    const drop = statements.indexOf('drop table if exists "old_articles"');
    expect(constraint).toBeGreaterThanOrEqual(0);
    expect(drop).toBeGreaterThan(constraint);
    expect(statements.join('\n')).not.toMatch(/CASCADE/i);
  });

  it('drops updated foreign keys and skips tables that have none blocking a drop', async () => {
    const { db, statements } = createDb({
      getForeignKeys: async () => [null, { name: 'articles_author_id_fk' }],
    });
    const emptyForeignKeys = { added: [], removed: [], updated: [], unchanged: [] };
    const schemaDiff = {
      tables: {
        added: [],
        removed: [{ name: 'old_articles', foreignKeys: [] }],
        updated: [
          {
            name: 'articles',
            columns: { added: [], removed: [], updated: [], unchanged: [] },
            indexes: { added: [], removed: [], updated: [], unchanged: [] },
            foreignKeys: {
              added: [],
              removed: [{ name: 'articles_author_id_fk', columns: ['author_id'] }],
              updated: [
                {
                  name: 'articles_category_id_fk',
                  object: {
                    name: 'articles_category_id_fk',
                    columns: ['category_id'],
                    referencedTable: 'categories',
                    referencedColumns: ['id'],
                    onDelete: 'SET NULL',
                  },
                },
              ],
              unchanged: [],
            },
          },
          {
            name: 'categories',
            columns: { added: [], removed: [], updated: [], unchanged: [] },
            indexes: { added: [], removed: [], updated: [], unchanged: [] },
            foreignKeys: emptyForeignKeys,
          },
        ],
        unchanged: [],
      },
    };

    await createSchemaBuilder(db).updateSchema(schemaDiff as any);

    const dropUpdated = statements.indexOf(dropConstraint('"articles"', 'articles_category_id_fk'));
    expect(dropUpdated).toBeGreaterThanOrEqual(0);
    expect(statements).toContain(dropConstraint('"articles"', 'articles_author_id_fk'));
    // the updated foreign key is created again once the removed table is gone
    const recreate = statements.findIndex((statement) =>
      statement.startsWith('alter table "articles" add constraint "articles_category_id_fk"')
    );
    expect(recreate).toBeGreaterThan(statements.indexOf('drop table if exists "old_articles"'));
    expect(statements.some((statement) => statement.startsWith('ALTER TABLE "categories"'))).toBe(
      false
    );
  });

  it('qualifies postgres identifiers and ignores tables that have no foreign keys', async () => {
    const { db, statements } = createDb({ schemaName: 'public' });
    const schema = {
      tables: [
        {
          name: 'articles',
          foreignKeys: [{ name: 'articles_author_id_fk', columns: ['author_id'] }],
        },
        { name: 'tags' },
      ],
    };

    await createSchemaBuilder(db).dropSchema(schema as any);

    expect(statements).toEqual([
      dropConstraint('"public"."articles"', 'articles_author_id_fk'),
      'drop table if exists "public"."tags"',
      'drop table if exists "public"."articles"',
    ]);
  });
});
