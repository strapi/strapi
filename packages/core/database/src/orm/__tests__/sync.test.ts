import { getTableConfig as getSqliteTableConfig } from 'drizzle-orm/sqlite-core';
import { getTableConfig as getPgTableConfig } from 'drizzle-orm/pg-core';
import { getTableConfig as getMysqlTableConfig } from 'drizzle-orm/mysql-core';

import { buildDrizzleTables, normalizeSqliteType, type OrmDialect } from '../tables';
import { createSchemaSync } from '../sync';
import type { Schema } from '../../schema/types';

const schema: Schema = {
  tables: [
    {
      name: 'tags',
      columns: [
        {
          name: 'id',
          type: 'increments',
          args: [{ primary: true, primaryKey: true }],
          notNullable: true,
        },
        { name: 'name', type: 'string', args: [] },
      ],
      indexes: [],
      foreignKeys: [],
    },
    {
      name: 'articles',
      columns: [
        {
          name: 'id',
          type: 'increments',
          args: [{ primary: true, primaryKey: true }],
          notNullable: true,
        },
        { name: 'title', type: 'string', args: [] },
        { name: 'body', type: 'text', args: ['longtext'] },
        { name: 'flag', type: 'boolean', args: [], defaultTo: false, notNullable: true },
        { name: 'published_at', type: 'datetime', args: [{ useTz: false, precision: 6 }] },
        { name: 'cover_id', type: 'integer', args: [], unsigned: true },
      ],
      indexes: [
        { name: 'articles_title_unique', columns: ['title'], type: 'unique' },
        { name: 'articles_cover_id_fk', columns: ['cover_id'] },
      ],
      foreignKeys: [
        {
          name: 'articles_cover_id_fk',
          columns: ['cover_id'],
          referencedTable: 'tags',
          referencedColumns: ['id'],
          onDelete: 'SET NULL',
        },
      ],
    },
  ],
};

const columnTypes = (dialect: OrmDialect) => {
  const tables = buildDrizzleTables(schema, { dialect });
  const getConfig = {
    sqlite: getSqliteTableConfig,
    postgres: getPgTableConfig,
    mysql: getMysqlTableConfig,
  }[dialect] as (table: unknown) => { columns: Array<{ name: string; getSQLType(): string }> };

  return Object.fromEntries(
    getConfig(tables.articles).columns.map((column) => [column.name, column.getSQLType()])
  );
};

describe('buildDrizzleTables', () => {
  test('uses the column types Knex created on postgres', () => {
    expect(columnTypes('postgres')).toEqual({
      id: 'serial',
      title: 'varchar(255)',
      body: 'text',
      flag: 'boolean',
      published_at: 'timestamp(6)',
      cover_id: 'integer',
    });
  });

  test('uses the column types Knex created on mysql', () => {
    expect(columnTypes('mysql')).toEqual({
      id: 'int unsigned',
      title: 'varchar(255)',
      body: 'longtext',
      flag: 'tinyint(1)',
      published_at: 'datetime(6)',
      cover_id: 'int unsigned',
    });
  });

  test('uses SQLite affinity names', () => {
    expect(columnTypes('sqlite')).toEqual({
      id: 'integer',
      title: 'text(255)',
      body: 'text',
      flag: 'numeric',
      published_at: 'numeric',
      cover_id: 'integer',
    });
  });

  test('skips MySQL indexes that are the implicit index of a foreign key', () => {
    const { indexes } = getMysqlTableConfig(
      buildDrizzleTables(schema, { dialect: 'mysql' }).articles as never
    );

    expect(indexes.map((index) => index.config.name)).toEqual(['articles_title_unique']);
  });
});

describe('normalizeSqliteType', () => {
  test.each([
    ['varchar(255)', 'text(255)'],
    ['datetime', 'numeric'],
    ['float', 'real'],
    ['bigint', 'integer'],
    ['json', 'json'],
    ['time', 'time'],
  ])('%s -> %s', (input, output) => {
    expect(normalizeSqliteType(input)).toBe(output);
  });
});

describe('createSchemaSync', () => {
  const withColumn = (base: Schema): Schema => {
    const next = structuredClone(base);
    next.tables[0].columns.push({ name: 'extra', type: 'string', args: [] });
    return next;
  };

  test.each<OrmDialect>(['sqlite', 'postgres', 'mysql'])(
    'plans nothing for an unchanged schema (%s)',
    async (dialect) => {
      const sync = createSchemaSync({ dialect, allowDataLoss: false });
      await expect(sync.plan(schema, structuredClone(schema))).resolves.toEqual([]);
    }
  );

  test('creates every table without a previous schema', async () => {
    const sync = createSchemaSync({ dialect: 'postgres', allowDataLoss: false });
    const statements = await sync.plan(undefined, schema);

    expect(statements.filter((s) => s.startsWith('CREATE TABLE'))).toHaveLength(2);
  });

  test('adds a new column', async () => {
    const sync = createSchemaSync({ dialect: 'postgres', allowDataLoss: false });

    await expect(sync.plan(schema, withColumn(schema))).resolves.toEqual([
      'ALTER TABLE "tags" ADD COLUMN "extra" varchar(255);',
    ]);
  });

  test('keeps removed columns and tables unless data loss is allowed', async () => {
    const next = withColumn(schema);
    const withoutArticles: Schema = { tables: [schema.tables[0]] };

    const safe = createSchemaSync({ dialect: 'postgres', allowDataLoss: false });
    await expect(safe.plan(next, schema)).resolves.toEqual([]);
    await expect(safe.plan(schema, withoutArticles)).resolves.toEqual([]);

    const force = createSchemaSync({ dialect: 'postgres', allowDataLoss: true });
    await expect(force.plan(next, schema)).resolves.toEqual([
      'ALTER TABLE "tags" DROP COLUMN "extra";',
    ]);
    await expect(force.plan(schema, withoutArticles)).resolves.toEqual(['DROP TABLE "articles";']);
  });

  test('creates instead of renaming a table', async () => {
    const renamed = structuredClone(schema);
    renamed.tables[0].name = 'labels';
    renamed.tables[1].foreignKeys[0].referencedTable = 'labels';

    const sync = createSchemaSync({ dialect: 'postgres', allowDataLoss: true });
    const statements = await sync.plan(schema, renamed);

    expect(statements.some((s) => s.includes('RENAME'))).toBe(false);
    expect(statements.some((s) => s.startsWith('CREATE TABLE "labels"'))).toBe(true);
  });
  test('skips the drop of a Postgres constraint that went with its column', async () => {
    const link = (other: string): Schema => ({
      tables: [
        {
          name: 'books_shelf_lnk',
          columns: [
            { name: 'id', type: 'increments', args: [{ primary: true, primaryKey: true }] },
            { name: 'book_id', type: 'integer', args: [], unsigned: true },
            { name: other, type: 'integer', args: [], unsigned: true },
          ],
          indexes: [{ name: 'books_shelf_lnk_uq', columns: ['book_id', other], type: 'unique' }],
          foreignKeys: [],
        },
      ],
    });

    const sync = createSchemaSync({ dialect: 'postgres', allowDataLoss: true });
    const statements = await sync.plan(link('shelf_id'), link('case_id'));

    expect(statements).toContain(
      'ALTER TABLE "books_shelf_lnk" DROP CONSTRAINT IF EXISTS "books_shelf_lnk_uq";'
    );
    expect(statements.filter((s) => /DROP (CONSTRAINT|INDEX) (?!IF EXISTS)/.test(s))).toEqual([]);
  });

  test.each<OrmDialect>(['sqlite', 'postgres', 'mysql'])(
    'keeps ON DELETE of a table added next to the one it references (%s)',
    async (dialect) => {
      const tags = schema.tables[0];
      const link: Schema['tables'][number] = {
        name: 'tags_lnk',
        columns: [
          { name: 'id', type: 'increments', args: [{ primary: true, primaryKey: true }] },
          { name: 'tag_id', type: 'integer', args: [], unsigned: true },
        ],
        indexes: [],
        foreignKeys: [
          {
            name: 'tags_lnk_fk',
            columns: ['tag_id'],
            referencedTable: 'tags',
            referencedColumns: ['id'],
            onDelete: 'CASCADE',
          },
        ],
      };

      const sync = createSchemaSync({ dialect, allowDataLoss: false });
      const statements = await sync.plan({ tables: [tags] }, { tables: [tags, link] });
      const foreignKey = statements.join('\n').match(/CONSTRAINT .tags_lnk_fk. FOREIGN KEY[^\n;]*/);

      expect(foreignKey?.[0]).toMatch(/ON DELETE CASCADE/);
    }
  );

  test('recreates the MySQL foreign key and index of a retargeted link column first', async () => {
    const table = (name: string): Schema['tables'][number] => ({
      name,
      columns: [{ name: 'id', type: 'increments', args: [{ primary: true, primaryKey: true }] }],
      indexes: [],
      foreignKeys: [],
    });
    const link = (column: string, target: string): Schema['tables'][number] => ({
      name: 'lnk',
      columns: [
        { name: 'id', type: 'increments', args: [{ primary: true, primaryKey: true }] },
        { name: 'book_id', type: 'integer', args: [], unsigned: true },
        { name: column, type: 'integer', args: [], unsigned: true },
      ],
      indexes: [
        { name: 'lnk_ifk', columns: [column] },
        { name: 'lnk_uq', columns: ['book_id', column], type: 'unique' },
      ],
      foreignKeys: [
        {
          name: 'lnk_ifk',
          columns: [column],
          referencedTable: target,
          referencedColumns: ['id'],
          onDelete: 'CASCADE',
        },
      ],
    });
    const tables = [table('books'), table('shelves'), table('cases')];

    const sync = createSchemaSync({ dialect: 'mysql', allowDataLoss: true });
    const statements = await sync.plan(
      { tables: [...tables, link('shelf_id', 'shelves')] },
      { tables: [...tables, link('case_id', 'cases')] }
    );
    const at = (pattern: RegExp) => statements.findIndex((s) => pattern.test(s));

    const dropColumn = at(/DROP COLUMN `shelf_id`/);
    expect(at(/DROP FOREIGN KEY `lnk_ifk`/)).toBeGreaterThanOrEqual(0);
    expect(at(/DROP FOREIGN KEY `lnk_ifk`/)).toBeLessThan(dropColumn);
    expect(
      at(/ADD CONSTRAINT `lnk_ifk` FOREIGN KEY \(`case_id`\) REFERENCES `cases`/)
    ).toBeGreaterThanOrEqual(0);
    expect(at(/UNIQUE INDEX `lnk_uq` ON `lnk` \(`book_id`,`case_id`\)/)).toBeGreaterThanOrEqual(0);
  });

  test('leaves foreign keys to the caller when it rebuilds a SQLite table', async () => {
    // a type change rebuilds the table on SQLite
    const changed = structuredClone(schema);
    changed.tables[1].columns[1] = { name: 'title', type: 'integer', args: [] };

    const sync = createSchemaSync({ dialect: 'sqlite', allowDataLoss: true });
    const statements = await sync.plan(schema, changed);

    expect(statements.some((s) => s.includes('__new_articles'))).toBe(true);
    expect(statements.some((s) => /pragma\s+foreign_keys/i.test(s))).toBe(false);
  });
});

describe('createSchemaSync protected tables', () => {
  const extra = (name: string) => ({
    name,
    columns: [{ name: 'id', type: 'increments', args: [], notNullable: true }],
    indexes: [],
    foreignKeys: [],
  });

  test('never drops reserved or protected tables, unless a dependency is dropped', async () => {
    const from: Schema = {
      tables: [
        ...schema.tables,
        extra('strapi_database_schema'),
        extra('audit_logs'),
        extra('history_versions'),
      ],
    };
    const sync = createSchemaSync({ dialect: 'postgres', allowDataLoss: true });

    const statements = await sync.plan(
      from,
      { tables: [schema.tables[0]] },
      {
        protectedTables: [
          { name: 'audit_logs' },
          { name: 'history_versions', dependsOn: [{ name: 'articles' }] },
        ],
      }
    );

    expect(statements.filter((s) => s.startsWith('DROP TABLE')).sort()).toEqual([
      'DROP TABLE "articles";',
      'DROP TABLE "history_versions";',
    ]);
  });
});
