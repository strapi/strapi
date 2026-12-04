import os from 'node:os';
import { snakeCase } from 'lodash';

import { Database } from '../../..';
import type { Transaction } from '../../../connection';
import type { Meta } from '../../../metadata';
import { createTestSql } from '../../../__tests__/sql.test.utils';
import { sql } from '../../../utils/sql';
import { createdDocumentId } from '../5.0.0-02-document-id';

/**
 * The migration runs on a real database: SQLite always, and Postgres and MySQL when
 * TEST_POSTGRES_URL / TEST_MYSQL_URL are set, e.g.
 * TEST_POSTGRES_URL=postgres://strapi:strapi@localhost:5432/strapi
 * TEST_MYSQL_URL=mysql://strapi:strapi@localhost:3306/strapi
 */
const clients = [
  { client: 'sqlite', connection: { filename: ':memory:' } as string | Record<string, unknown> },
  { client: 'postgres', connection: process.env.TEST_POSTGRES_URL },
  { client: 'mysql', connection: process.env.TEST_MYSQL_URL },
].filter((entry) => entry.connection);

const silentLogger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };

/** The fields of a model the migration reads */
type TestMeta = Pick<Meta, 'tableName' | 'singularName'> & { attributes: Record<string, unknown> };

type Statement = { sql: string; params: unknown[]; affectedRows: number };

const createDb = (client: string, connection: unknown) =>
  new Database({
    connection: { client, connection: connection as any, pool: { min: 0, max: 2 } },
    settings: { migrations: { dir: os.tmpdir() } },
    logger: silentLogger,
  });

const insertRows = async (db: Database, table: string, rows: Array<Record<string, unknown>>) => {
  if (rows.length === 0) {
    return;
  }

  const columns = Object.keys(rows[0]);
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await db.connection.execute(
      sql`insert into ${db.table(table)} (${sql.join(
        columns.map((column) => sql.identifier(column)),
        sql`, `
      )}) values ${sql.join(
        chunk.map(
          (row) =>
            sql`(${sql.join(
              columns.map((column) => sql`${row[column] ?? null}`),
              sql`, `
            )})`
        ),
        sql`, `
      )}`
    );
  }
};

interface RunOptions {
  /** hasColumn reports no document_id column, as if another process added it meanwhile */
  hideDocumentIdColumn?: boolean;
  /** error thrown by the ADD COLUMN statement instead of running it */
  addColumnError?: Error;
}

/**
 * Runs the migration in a transaction, recording each statement it runs on the transaction
 * with the rows it changed.
 */
const runMigration = async (db: Database, metas: TestMeta[], options: RunOptions = {}) => {
  jest
    .spyOn(db.metadata, 'values')
    .mockReturnValue(metas as unknown as ReturnType<Database['metadata']['values']>);

  const statements: Statement[] = [];
  const addColumnCalls: string[] = [];
  let savepoints = 0;
  const trx = await db.connection.transaction();

  // the ADD COLUMN statement runs on the transaction, or in a savepoint of it on postgres
  const interceptAddColumn = (text: string) => {
    if (/alter table/i.test(text)) {
      addColumnCalls.push(text);
      if (options.addColumnError) {
        throw options.addColumnError;
      }
    }
  };

  const execute = trx.execute.bind(trx);
  jest.spyOn(trx, 'execute').mockImplementation((async (query: any, executeOptions: any) => {
    const rendered = db.connection.toSQL(query);
    const isColumnLookup = /table_info|information_schema\.columns/.test(rendered.sql);
    if (options.hideDocumentIdColumn && isColumnLookup) {
      return { rows: [], affectedRows: 0 };
    }

    interceptAddColumn(rendered.sql);
    const result = await execute(query, executeOptions);
    statements.push({ ...rendered, affectedRows: result.affectedRows });
    return result;
  }) as Transaction['execute']);

  const savepoint = trx.savepoint.bind(trx);
  jest.spyOn(trx, 'savepoint').mockImplementation(async () => {
    savepoints += 1;
    const sp = await savepoint();
    const run = sp.execute.bind(sp);
    jest.spyOn(sp, 'execute').mockImplementation((async (query: any, executeOptions: any) => {
      interceptAddColumn(db.connection.toSQL(query).sql);
      return run(query, executeOptions);
    }) as Transaction['execute']);
    return sp;
  });

  try {
    await createdDocumentId.up(trx, db);
    await trx.commit();
  } catch (error) {
    await trx.rollback();
    throw error;
  }

  return { statements, addColumnCalls, savepoints };
};

const updatesOf = (statements: Statement[], table: string) =>
  statements.filter(({ sql: text }) => /^update/i.test(text) && text.includes(table));

const expectValidBackfill = (rows: Array<{ document_id: unknown }>, expectedTotal: number) => {
  expect(rows).toHaveLength(expectedTotal);
  expect(
    rows.every((row) => typeof row.document_id === 'string' && row.document_id.length > 0)
  ).toBe(true);
  expect(new Set(rows.map((row) => row.document_id)).size).toBe(expectedTotal);
};

describe.each(clients)('createdDocumentId migration on $client', ({ client, connection }) => {
  let db: Database;
  const filesTable = `files_${process.pid}`;
  const filesMeta = { tableName: filesTable, singularName: 'file', attributes: { documentId: {} } };

  beforeEach(async () => {
    db = createDb(client, connection);
    await createTestSql(db).dropTable(filesTable, { ifExists: true });
  });

  afterEach(async () => {
    await createTestSql(db).dropTable(filesTable, { ifExists: true });
    await db.destroy();
    jest.restoreAllMocks();
  });

  const createFiles = async (rowCount: number, { withColumn = false } = {}) => {
    const testSql = createTestSql(db);
    await testSql.createTable(filesTable, [
      'id',
      ['name', 'string'],
      ...(withColumn ? [['document_id', 'string'] as [string, string]] : []),
    ]);
    await insertRows(
      db,
      filesTable,
      Array.from({ length: rowCount }, (_, index) => ({ name: `file ${index}` }))
    );
  };

  const readFiles = () =>
    createTestSql(db).select<{ id: number; document_id: unknown }>(filesTable, [
      'id',
      'document_id',
    ]);

  describe('idempotent recovery (CMS-689)', () => {
    it('creates the column and backfills document_id on a fresh run', async () => {
      await createFiles(2);

      const { statements, addColumnCalls, savepoints } = await runMigration(db, [filesMeta]);

      expect(addColumnCalls).toHaveLength(1);
      // only postgres needs a savepoint to survive a failed ALTER; MySQL commits DDL
      // implicitly, which would drop the savepoint before its release
      expect(savepoints).toBe(client === 'postgres' ? 1 : 0);
      expect(await createTestSql(db).hasColumn(filesTable, 'document_id')).toBe(true);
      expectValidBackfill(await readFiles(), 2);
      // one update statement for the batch
      expect(updatesOf(statements, filesTable).map((u) => u.affectedRows)).toEqual([2]);
    });

    it('still backfills NULL document_id rows when the column already exists', async () => {
      await createFiles(3, { withColumn: true });

      const { statements, addColumnCalls } = await runMigration(db, [filesMeta]);

      expect(addColumnCalls).toEqual([]);
      expectValidBackfill(await readFiles(), 3);
      expect(updatesOf(statements, filesTable).map((u) => u.affectedRows)).toEqual([3]);
    });

    it('skips backfill when no rows need document_id', async () => {
      await createFiles(0, { withColumn: true });
      await insertRows(db, filesTable, [{ name: 'done', document_id: 'doc-existing' }]);

      const { statements, addColumnCalls } = await runMigration(db, [filesMeta]);

      expect(addColumnCalls).toEqual([]);
      expect(updatesOf(statements, filesTable)).toEqual([]);
      expect(await readFiles()).toEqual([{ id: 1, document_id: 'doc-existing' }]);
    });

    it('skips tables that do not exist', async () => {
      const { statements, addColumnCalls } = await runMigration(db, [filesMeta]);

      expect(addColumnCalls).toEqual([]);
      expect(statements.some(({ sql: text }) => /^(update|alter)/i.test(text))).toBe(false);
    });

    it('tolerates the database "column already exists" error during ADD COLUMN and still backfills', async () => {
      // another process added the column after hasColumn looked: the real ADD COLUMN fails
      await createFiles(2, { withColumn: true });

      const { addColumnCalls } = await runMigration(db, [filesMeta], {
        hideDocumentIdColumn: true,
      });

      expect(addColumnCalls).toHaveLength(1);
      expectValidBackfill(await readFiles(), 2);
    });

    it('tolerates Postgres 42701 "column already exists" during ADD COLUMN and still backfills', async () => {
      await createFiles(2, { withColumn: true });
      const duplicateColumnError = Object.assign(
        new Error('column "document_id" of relation "files" already exists'),
        { code: '42701' }
      );

      const { addColumnCalls } = await runMigration(db, [filesMeta], {
        hideDocumentIdColumn: true,
        addColumnError: duplicateColumnError,
      });

      expect(addColumnCalls).toHaveLength(1);
      expectValidBackfill(await readFiles(), 2);
    });

    it('tolerates MySQL 1060 "Duplicate column name" during ADD COLUMN', async () => {
      await createFiles(1, { withColumn: true });
      const duplicateColumnError = Object.assign(new Error('Duplicate entry'), { errno: 1060 });

      await runMigration(db, [filesMeta], {
        hideDocumentIdColumn: true,
        addColumnError: duplicateColumnError,
      });

      expectValidBackfill(await readFiles(), 1);
    });

    it('rethrows non-duplicate-column errors during ADD COLUMN', async () => {
      await createFiles(2);
      const otherError = Object.assign(new Error('disk full'), { code: '53100' });

      await expect(runMigration(db, [filesMeta], { addColumnError: otherError })).rejects.toThrow(
        'disk full'
      );
      expect(await createTestSql(db).hasColumn(filesTable, 'document_id')).toBe(false);
    });

    if (client === 'sqlite') {
      it('uses a smaller batch size (250) on SQLite', async () => {
        await createFiles(300);

        const { statements } = await runMigration(db, [filesMeta]);

        expect(updatesOf(statements, filesTable).map((u) => u.affectedRows)).toEqual([250, 50]);
        expectValidBackfill(await readFiles(), 300);
      });
    } else {
      it('batches large backfills using the default batch size (1000)', async () => {
        await createFiles(1500, { withColumn: true });

        const { statements } = await runMigration(db, [filesMeta]);

        expect(updatesOf(statements, filesTable).map((u) => u.affectedRows)).toEqual([1000, 500]);
        expectValidBackfill(await readFiles(), 1500);
      });
    }
  });
});

describe.each(clients)(
  'createdDocumentId migration on $client — localized tables (union-find clustering)',
  ({ client, connection }) => {
    type Link = Record<string, number>;
    type UpdateCall = { id: number; document_id: string };

    const tableName = `categories_${process.pid}`;
    const singularName = 'category';
    const joinColumn = snakeCase(`${singularName}_id`);
    const inverseJoinColumn = snakeCase(`inv_${singularName}_id`);
    const joinTableName = snakeCase(`${tableName}_localizations_links`);

    let db: Database;

    const dropTables = async () => {
      const testSql = createTestSql(db);
      await testSql.dropTable(joinTableName, { ifExists: true });
      await testSql.dropTable(tableName, { ifExists: true });
    };

    beforeEach(async () => {
      db = createDb(client, connection);
      await dropTables();
    });

    afterEach(async () => {
      await dropTables();
      await db.destroy();
      jest.restoreAllMocks();
    });

    const runLocalizedMigration = async (
      options: {
        pendingRows?: Array<{ id: number }>;
        links?: Link[];
        existingDocumentIds?: Record<number, string>;
      } = {}
    ) => {
      const { pendingRows = [], links = [], existingDocumentIds = {} } = options;
      const testSql = createTestSql(db);

      await testSql.createTable(tableName, [
        ['id', 'integer'],
        ['document_id', 'string'],
      ]);
      await testSql.createTable(joinTableName, [
        [joinColumn, 'integer'],
        [inverseJoinColumn, 'integer'],
      ]);

      const migratedRows = Object.entries(existingDocumentIds).map(([id, documentId]) => ({
        id: Number(id),
        document_id: documentId,
      }));
      await insertRows(db, tableName, [
        ...pendingRows.map(({ id }) => ({ id, document_id: null })),
        ...migratedRows,
      ]);
      await insertRows(db, joinTableName, links);

      const { statements } = await runMigration(db, [
        { tableName, singularName, attributes: { documentId: {} } },
      ]);

      const rows = await testSql.select<{ id: number; document_id: string | null }>(tableName, [
        'id',
        'document_id',
      ]);
      const pendingIds = new Set(pendingRows.map(({ id }) => id));
      const updateCalls: UpdateCall[] = rows
        .filter((row) => pendingIds.has(row.id) && row.document_id !== null)
        .map((row) => ({ id: row.id, document_id: row.document_id as string }));

      return {
        rows,
        updateCalls,
        // one update statement per document_id group, with the rows it wrote
        groupedUpdateCalls: updatesOf(statements, tableName).map((u) => u.affectedRows),
        // the ids of each link lookup are bound once per join column
        linkWhereInChunkSizes: statements
          .filter(({ sql: text }) => /^select/i.test(text) && text.includes(joinTableName))
          .map(({ params }) => params.length / 2),
      };
    };

    const clusterByDocumentId = (updateCalls: UpdateCall[]) => {
      const byDocumentId = new Map<string, number[]>();
      for (const { id, document_id: documentId } of updateCalls) {
        const cluster = byDocumentId.get(documentId);
        if (cluster) {
          cluster.push(id);
        } else {
          byDocumentId.set(documentId, [id]);
        }
      }
      return [...byDocumentId.values()].map((ids) => ids.sort((a, b) => a - b));
    };

    it('assigns every row its own document_id when the link table has no rows (matches the pre-fix per-row result, in one pass instead of one query per row)', async () => {
      const h = await runLocalizedMigration({
        pendingRows: [{ id: 1 }, { id: 2 }, { id: 3 }],
        links: [],
      });

      expect(h.updateCalls).toHaveLength(3);
      const clusters = clusterByDocumentId(h.updateCalls);
      expect(clusters.sort()).toEqual([[1], [2], [3]]);
    });

    it('groups two directly linked rows under the same document_id', async () => {
      const h = await runLocalizedMigration({
        pendingRows: [{ id: 1 }, { id: 2 }, { id: 3 }],
        links: [{ [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 }],
      });

      const clusters = clusterByDocumentId(h.updateCalls).sort((a, b) => a[0] - b[0]);
      expect(clusters).toEqual([[1, 2], [3]]);
    });

    it('groups a transitive chain (A<->B, B<->C, no direct A<->C link) into a single document_id', async () => {
      const h = await runLocalizedMigration({
        pendingRows: [{ id: 1 }, { id: 2 }, { id: 3 }],
        links: [
          { [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 },
          { [snakeCase('category_id')]: 2, [snakeCase('inv_category_id')]: 3 },
        ],
      });

      const clusters = clusterByDocumentId(h.updateCalls);
      expect(clusters).toEqual([[1, 2, 3]]);
    });

    it('keeps multiple independent clusters separate', async () => {
      const h = await runLocalizedMigration({
        pendingRows: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
        links: [
          { [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 },
          { [snakeCase('category_id')]: 3, [snakeCase('inv_category_id')]: 4 },
        ],
      });

      const clusters = clusterByDocumentId(h.updateCalls).sort((a, b) => a[0] - b[0]);
      expect(clusters).toEqual([
        [1, 2],
        [3, 4],
      ]);
    });

    it('ignores links pointing at a genuinely missing id (no row, no document_id) — does not throw or merge into it', async () => {
      const h = await runLocalizedMigration({
        pendingRows: [{ id: 1 }, { id: 2 }],
        // 999 has no row with an existing document_id — must not throw or merge into it
        links: [{ [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 999 }],
      });

      const clusters = clusterByDocumentId(h.updateCalls).sort((a, b) => a[0] - b[0]);
      expect(clusters).toEqual([[1], [2]]);
    });

    describe('retry: mixed pending/already-migrated rows', () => {
      it('adopts an already-migrated direct sibling instead of minting a new document_id', async () => {
        const h = await runLocalizedMigration({
          pendingRows: [{ id: 1 }],
          // 2 already has a document_id — a retry after a partial prior run
          links: [{ [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 }],
          existingDocumentIds: { 2: 'doc-existing' },
        });

        expect(h.updateCalls).toEqual([{ id: 1, document_id: 'doc-existing' }]);
      });

      it('adopts the existing document_id when the pending row is on the inverse join column', async () => {
        const h = await runLocalizedMigration({
          pendingRows: [{ id: 2 }],
          // migrated hub (1) is on joinColumn, pending row (2) is on inverseJoinColumn
          links: [{ [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 }],
          existingDocumentIds: { 1: 'doc-existing' },
        });

        expect(h.updateCalls).toEqual([{ id: 2, document_id: 'doc-existing' }]);
      });

      it('propagates an existing document_id across a chain reached only through an already-migrated middle row (A-C via migrated B)', async () => {
        const h = await runLocalizedMigration({
          pendingRows: [{ id: 1 }, { id: 3 }],
          links: [
            { [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 },
            { [snakeCase('category_id')]: 2, [snakeCase('inv_category_id')]: 3 },
          ],
          existingDocumentIds: { 2: 'doc-existing' },
        });

        const clusters = clusterByDocumentId(h.updateCalls);
        expect(clusters).toEqual([[1, 3]]);
        expect(h.updateCalls.every((c) => c.document_id === 'doc-existing')).toBe(true);
      });

      it('handles leftover NULLs after a partial cluster write: one cluster adopts, an unrelated cluster still mints', async () => {
        const h = await runLocalizedMigration({
          pendingRows: [{ id: 1 }, { id: 3 }, { id: 4 }],
          links: [
            // cluster A: 1 (pending) <-> 2 (already migrated) — must adopt
            { [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 },
            // cluster B: 3 <-> 4, both still pending — must mint fresh, shared
            { [snakeCase('category_id')]: 3, [snakeCase('inv_category_id')]: 4 },
          ],
          existingDocumentIds: { 2: 'doc-existing' },
        });

        const byId = new Map(h.updateCalls.map((c) => [c.id, c.document_id]));
        expect(byId.get(1)).toBe('doc-existing');
        expect(byId.get(3)).toBe(byId.get(4));
        expect(byId.get(3)).not.toBe('doc-existing');
      });

      it('unifies onto one deterministic id when a cluster already carries more than one existing document_id', async () => {
        const h = await runLocalizedMigration({
          pendingRows: [{ id: 2 }],
          // an inconsistent prior partial write left 1 and 3 with two different ids
          links: [
            { [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 },
            { [snakeCase('category_id')]: 2, [snakeCase('inv_category_id')]: 3 },
          ],
          existingDocumentIds: { 1: 'doc-b', 3: 'doc-a' },
        });

        // deterministic: lexicographically smallest of the conflicting ids
        expect(h.updateCalls).toEqual([{ id: 2, document_id: 'doc-a' }]);
      });

      it('never overwrites a row that already has a document_id', async () => {
        const h = await runLocalizedMigration({
          pendingRows: [{ id: 1 }],
          links: [{ [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 }],
          existingDocumentIds: { 2: 'doc-existing' },
        });

        expect(h.rows).toContainEqual({ id: 2, document_id: 'doc-existing' });
        expect(h.updateCalls).toEqual([{ id: 1, document_id: 'doc-existing' }]);
        // the update wrote the pending row only
        expect(h.groupedUpdateCalls).toEqual([1]);
      });

      it('merges rather than overwrites when two unrelated clusters resolve to the same document_id', async () => {
        const h = await runLocalizedMigration({
          pendingRows: [{ id: 1 }, { id: 3 }],
          // two disjoint clusters — 1<->2 and 3<->4 — that happen to adopt the same id
          links: [
            { [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 },
            { [snakeCase('category_id')]: 3, [snakeCase('inv_category_id')]: 4 },
          ],
          existingDocumentIds: { 2: 'doc-shared', 4: 'doc-shared' },
        });

        // both clusters' pending rows must be written, merged into the same write group —
        // a plain Map.set(documentId, ...) per cluster would let the second overwrite the first
        expect(h.updateCalls.sort((a, b) => a.id - b.id)).toEqual([
          { id: 1, document_id: 'doc-shared' },
          { id: 3, document_id: 'doc-shared' },
        ]);
        expect(h.groupedUpdateCalls).toHaveLength(1);
      });
    });

    it('writes one whereIn per cluster instead of one update per row', async () => {
      const h = await runLocalizedMigration({
        pendingRows: [{ id: 1 }, { id: 2 }, { id: 3 }],
        links: [{ [snakeCase('category_id')]: 1, [snakeCase('inv_category_id')]: 2 }],
      });

      // cluster {1,2} + cluster {3} => 2 write calls, not 3
      expect(h.groupedUpdateCalls.sort()).toEqual([1, 2]);
      expect(h.updateCalls).toHaveLength(3);
    });

    (client === 'sqlite' ? it.skip : it)(
      'fetches links in batches rather than a single unbounded whereIn (avoids exceeding the driver bound-parameter limit)',
      async () => {
        const pendingRows = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1 }));
        const h = await runLocalizedMigration({
          pendingRows,
          links: [],
        });

        expect(h.linkWhereInChunkSizes).toEqual([1000, 1000, 500]);
        expect(h.updateCalls).toHaveLength(2500);
        // every row is its own cluster since there are no links
        expect(new Set(h.updateCalls.map((c) => c.document_id)).size).toBe(2500);
      }
    );

    it('does nothing when there are no rows pending a document_id', async () => {
      const h = await runLocalizedMigration({ pendingRows: [], links: [] });

      expect(h.updateCalls).toEqual([]);
    });

    (client === 'sqlite' ? it : it.skip)(
      'uses the smaller SQLite batch size (250) for link discovery, same as the non-localized path',
      async () => {
        const pendingRows = Array.from({ length: 260 }, (_, i) => ({ id: i + 1 }));
        const h = await runLocalizedMigration({
          pendingRows,
          links: [],
        });

        expect(h.linkWhereInChunkSizes).toEqual([250, 10]);
        expect(h.updateCalls).toHaveLength(260);
      }
    );

    (client === 'sqlite' ? it.skip : it)(
      'clusters and batches correctly with the default batch size (1000) on postgres and mysql',
      async () => {
        const pendingRows = Array.from({ length: 1200 }, (_, i) => ({ id: i + 1 }));
        // link every even id to the next odd id, forming 600 two-row clusters
        const links = [];
        for (let i = 1; i <= 1200; i += 2) {
          links.push({ [snakeCase('category_id')]: i, [snakeCase('inv_category_id')]: i + 1 });
        }
        const h = await runLocalizedMigration({
          pendingRows,
          links,
        });

        expect(h.linkWhereInChunkSizes).toEqual([1000, 200]);
        expect(h.updateCalls).toHaveLength(1200);
        const clusters = clusterByDocumentId(h.updateCalls);
        expect(clusters).toHaveLength(600);
        expect(clusters.every((cluster) => cluster.length === 2)).toBe(true);
      }
    );
  }
);
