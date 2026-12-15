import knex from 'knex';

import createQueryBuilder from '../query-builder';
import { buildStatusSortExpression } from '../helpers/order-by';
import { createScopeRegistry } from '../scopes';
import type { Database } from '../..';

/**
 * Regression tests for issue #26746.
 *
 * When a relation filter forces the query builder to JOIN (and therefore apply
 * `SELECT DISTINCT` to dedupe the joined rows) while the list view is sorted by
 * "status", the status sort compiles to an `ORDER BY CASE ... END` ranking.
 *
 * PostgreSQL rejects `SELECT DISTINCT` combined with an `ORDER BY` expression
 * that is not present in the SELECT list:
 *   "for SELECT DISTINCT, ORDER BY expressions must appear in select list".
 */

const UID = 'api::article.article';
const I18N_UID = 'api::article-i18n.article-i18n';

type BuildDbOptions = {
  uid?: string;
  tableName?: string;
  i18n?: boolean;
  customStatus?: boolean;
  draftAndPublish?: boolean;
};

const buildDb = ({
  uid = UID,
  tableName = 'articles',
  i18n = false,
  customStatus = false,
  draftAndPublish = false,
}: BuildDbOptions = {}) => {
  // Real pg knex instance — used purely to render the SQL string (no connection).
  const connection = knex({ client: 'pg' });

  const attributes: Record<string, unknown> = {
    id: { type: 'integer', columnName: 'id' },
    documentId: { type: 'string', columnName: 'document_id' },
    publishedAt: { type: 'datetime', columnName: 'published_at' },
    updatedAt: { type: 'datetime', columnName: 'updated_at' },
    title: { type: 'string', columnName: 'title' },
  };

  if (i18n) {
    attributes.locale = { type: 'string', columnName: 'locale' };
  }

  if (customStatus) {
    attributes.status = { type: 'string', columnName: 'status' };
  }

  const meta = {
    uid,
    tableName,
    draftAndPublish,
    attributes,
  };

  const db = {
    connection,
    getConnection(tableNameArg?: string) {
      return tableNameArg ? connection(tableNameArg) : connection;
    },
    unstable_scopes: createScopeRegistry(),
    metadata: {
      get(metaUid: string) {
        if (metaUid === uid) {
          return meta;
        }
        throw new Error(`Unknown uid ${metaUid}`);
      },
    },
    dialect: {
      useReturning() {
        return false;
      },
      transformErrors(error: Error) {
        throw error;
      },
    },
  } as unknown as Database;

  return { db, uid };
};

const addRelationJoin = (qb: ReturnType<typeof createQueryBuilder>) => {
  qb.join({
    alias: 't1',
    referencedTable: 'authors',
    referencedColumn: 'id',
    rootColumn: 'author_id',
    rootTable: 't0',
  });
};

const getSqlParts = (qb: ReturnType<typeof createQueryBuilder>) => {
  const { sql } = qb.getKnexQuery().toSQL();
  const lower = sql.toLowerCase();
  const orderIdx = lower.indexOf(' order by ');

  return {
    sql: lower,
    beforeOrder: orderIdx >= 0 ? lower.slice(0, orderIdx) : lower,
    orderClause: orderIdx >= 0 ? lower.slice(orderIdx) : '',
  };
};

const extractStatusCase = (clause: string) => {
  const match = clause.match(/case when not exists[\s\S]+? else 2 end/);

  return match?.[0] ?? '';
};

describe('Sorting a custom status attribute', () => {
  it('matches published siblings when locale is null without mixing non-null locales', async () => {
    const connection = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });

    try {
      await connection.schema.createTable('articles', (table) => {
        table.string('document_id');
        table.string('locale');
        table.integer('published_at');
        table.integer('updated_at');
      });
      await connection('articles').insert([
        { document_id: 'draft', locale: null, published_at: null, updated_at: 1 },
        { document_id: 'published', locale: null, published_at: null, updated_at: 1 },
        { document_id: 'published', locale: null, published_at: 1, updated_at: 1 },
        { document_id: 'other-locale', locale: 'en', published_at: null, updated_at: 1 },
        { document_id: 'other-locale', locale: 'fr', published_at: 1, updated_at: 1 },
      ]);

      const rows = await connection('articles as t0')
        .select('document_id')
        .whereNull('t0.published_at')
        .orderBy(buildStatusSortExpression({ connection }, 'articles', 't0', true), 'desc');

      expect(rows.map((row: { document_id: string }) => row.document_id)).toEqual([
        'published',
        'draft',
        'other-locale',
      ]);
    } finally {
      await connection.destroy();
    }
  });
  it.each(['status', { status: 'asc' }] as const)(
    'uses publication status for a legacy draft and publish model with sort %s',
    (orderBy) => {
      const { db, uid } = buildDb({ customStatus: true, draftAndPublish: true });
      const qb = createQueryBuilder(uid, db);
      qb.init({ orderBy, limit: 10 });
      const { sql } = getSqlParts(qb);
      expect(sql.toLowerCase()).toContain('case when');
    }
  );
  it.each([
    ['a string sort', 'status', 'asc'],
    ['an ascending object sort', { status: 'asc' }, 'asc'],
    ['a descending object sort', { status: 'desc' }, 'desc'],
  ] as const)('uses the status column for %s', (_description, orderBy, direction) => {
    const { db, uid } = buildDb({ customStatus: true });
    const qb = createQueryBuilder(uid, db);

    qb.init({ orderBy, limit: 10, offset: 0 });

    const { sql, orderClause } = getSqlParts(qb);

    expect(orderClause).toContain(`"t0"."status" ${direction}`);
    expect(sql).not.toContain('case when');
    expect(orderClause).toContain('"t0"."id" asc');
  });
});

describe('Status sort with DISTINCT (issue #26746)', () => {
  it('includes the status CASE expression in the SELECT list when DISTINCT is applied', () => {
    const { db, uid } = buildDb();
    const qb = createQueryBuilder(uid, db);

    addRelationJoin(qb);
    qb.init({ orderBy: 'status', limit: 10, offset: 0 });

    const { sql, beforeOrder, orderClause } = getSqlParts(qb);

    expect(sql).toContain('distinct');
    expect(beforeOrder).toContain('case when not exists');
    expect(orderClause).toContain('case when not exists');

    const selectCase = extractStatusCase(beforeOrder);
    const orderCase = extractStatusCase(orderClause);

    expect(selectCase).toBeTruthy();
    expect(selectCase).toEqual(orderCase);
  });

  it('does not add the status CASE to SELECT when DISTINCT is used without status sort', () => {
    const { db, uid } = buildDb();
    const qb = createQueryBuilder(uid, db);

    addRelationJoin(qb);
    qb.init({ orderBy: { title: 'asc' }, limit: 10, offset: 0 });

    const { sql, beforeOrder, orderClause } = getSqlParts(qb);

    expect(sql).toContain('distinct');
    expect(beforeOrder).not.toContain('case when');
    expect(orderClause).not.toContain('case when');
  });

  it('does not apply DISTINCT for status sort without joins', () => {
    const { db, uid } = buildDb();
    const qb = createQueryBuilder(uid, db);

    qb.init({ orderBy: { status: 'desc' }, limit: 10, offset: 0 });

    const { sql, beforeOrder, orderClause } = getSqlParts(qb);

    expect(sql).not.toContain('distinct');
    expect(beforeOrder).not.toContain('case when');
    expect(orderClause).toContain('case when');
  });

  it('includes locale in the status CASE subquery for i18n content types', () => {
    const { db, uid } = buildDb({
      uid: I18N_UID,
      tableName: 'articles_i18n',
      i18n: true,
    });
    const qb = createQueryBuilder(uid, db);

    addRelationJoin(qb);
    qb.init({ orderBy: { status: 'asc' }, limit: 10, offset: 0 });

    const { beforeOrder, orderClause } = getSqlParts(qb);

    expect(beforeOrder).toMatch(/sub\.locale\s*=\s*"?t0"?\."?locale"?/);
    expect(orderClause).toMatch(/sub\.locale\s*=\s*"?t0"?\."?locale"?/);
  });

  it('appends id tie-break after status CASE when paginated with DISTINCT', () => {
    const { db, uid } = buildDb();
    const qb = createQueryBuilder(uid, db);

    addRelationJoin(qb);
    qb.init({ orderBy: { status: 'desc' }, limit: 10, offset: 0 });

    const { sql, beforeOrder } = getSqlParts(qb);
    const caseIdx = sql.indexOf('case when');
    const idIdx = sql.indexOf('"t0"."id" asc');

    expect(beforeOrder).toContain('case when');
    expect(caseIdx).toBeGreaterThan(-1);
    expect(idIdx).toBeGreaterThan(-1);
    expect(caseIdx).toBeLessThan(idIdx);
  });
});
