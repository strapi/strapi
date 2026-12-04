import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { Database, sql } from '@strapi/database';
import { createLocalizationService } from '../../services/localization';
import { equals, insertStatement, type Row, type SQL } from '../../utils/sql';

import { discardDocumentDrafts } from '../database/5.0.0-discard-drafts';

const ARTICLE_UID = 'api::article.article';
const TAG_UID = 'api::tag.tag';
const JOIN_TABLE = 'tags_articles_links';

// the sqlite dialect resolves the filename to a path, so ':memory:' would become a file on disk
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-discard-drafts-'));

const database = new Database({
  connection: {
    client: 'sqlite',
    connection: { filename: path.join(tmpDir, 'migration.db') },
  },
  settings: {
    runMigrations: false,
    migrations: { dir: path.join(tmpDir, 'migrations') },
  },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
});

const selectRows = async (query: SQL): Promise<Row[]> => (await database.execute(query)).rows;

const selectFirst = async (tableName: string, where: SQL) => {
  const [row] = await selectRows(
    sql`select * from ${database.table(tableName)} where ${where} limit 1`
  );
  return row;
};

const insertRows = (tableName: string, rows: Row | Row[]) =>
  database.execute(insertStatement(database, tableName, Array.isArray(rows) ? rows : [rows]));

const deleteRows = (tableName: string) =>
  database.execute(sql`delete from ${database.table(tableName)}`);

const isNull = (column: string) => sql`${sql.identifier(column)} is null`;
const isNotNull = (column: string) => sql`${sql.identifier(column)} is not null`;

/** The real sqlite database, with the metadata of the test models */
const withMetadata = (metadata: Record<string, unknown>): Database =>
  Object.assign(Object.create(database), { metadata }) as Database;

const i18nLocalizationsAttribute = {
  type: 'relation',
  relation: 'oneToMany',
  target: ARTICLE_UID,
  unstable_virtual: true,
  joinColumn: {
    name: 'document_id',
    referencedColumn: 'document_id',
    referencedTable: 'articles',
  },
};

const tagToArticleJoinTable = {
  name: JOIN_TABLE,
  joinColumn: {
    name: 'tag_id',
    referencedColumn: 'id',
    referencedTable: 'tags',
  },
  inverseJoinColumn: {
    name: 'article_id',
    referencedColumn: 'id',
    referencedTable: 'articles',
  },
  orderColumnName: 'tag_order',
  orderBy: { tag_order: 'asc' },
  inverseOrderColumnName: 'article_order',
};

const articleToTagJoinTable = {
  name: JOIN_TABLE,
  joinColumn: {
    name: 'article_id',
    referencedColumn: 'id',
    referencedTable: 'articles',
  },
  inverseJoinColumn: {
    name: 'tag_id',
    referencedColumn: 'id',
    referencedTable: 'tags',
  },
  orderColumnName: 'article_order',
  orderBy: { article_order: 'asc' },
  inverseOrderColumnName: 'tag_order',
};

const articleAttributesBase = {
  documentId: { type: 'string', columnName: 'document_id' },
  title: { type: 'string', columnName: 'title' },
  publishedAt: { type: 'datetime', columnName: 'published_at' },
  createdAt: { type: 'datetime', columnName: 'created_at' },
  updatedAt: { type: 'datetime', columnName: 'updated_at' },
  locale: { type: 'string', columnName: 'locale' },
  localizations: i18nLocalizationsAttribute,
  createdBy: {
    type: 'relation',
    relation: 'oneToOne',
    target: 'admin::user',
    joinColumn: { name: 'created_by_id', referencedColumn: 'id' },
  },
  updatedBy: {
    type: 'relation',
    relation: 'oneToOne',
    target: 'admin::user',
    joinColumn: { name: 'updated_by_id', referencedColumn: 'id' },
  },
};

const articleAttributes = {
  ...articleAttributesBase,
  tags: {
    type: 'relation',
    relation: 'manyToMany',
    target: TAG_UID,
    mappedBy: 'articles',
    joinTable: articleToTagJoinTable,
  },
};

const tagAttributes = {
  documentId: { type: 'string', columnName: 'document_id' },
  name: { type: 'string', columnName: 'name' },
  articles: {
    type: 'relation',
    relation: 'manyToMany',
    target: ARTICLE_UID,
    inversedBy: 'tags',
    joinTable: tagToArticleJoinTable,
  },
};

const articleOwnsTagsAttributes = {
  ...articleAttributesBase,
  tags: {
    type: 'relation',
    relation: 'manyToMany',
    target: TAG_UID,
    inversedBy: 'articles',
    joinTable: articleToTagJoinTable,
  },
};

const tagMappedByAttributes = {
  ...tagAttributes,
  articles: {
    type: 'relation',
    relation: 'manyToMany',
    target: ARTICLE_UID,
    mappedBy: 'tags',
    joinTable: articleToTagJoinTable,
  },
};

const articleMeta = {
  uid: ARTICLE_UID,
  tableName: 'articles',
  singularName: 'article',
  attributes: articleAttributes,
};

const tagMeta = {
  uid: TAG_UID,
  tableName: 'tags',
  singularName: 'tag',
  attributes: tagAttributes,
};

const adminUserMeta = {
  uid: 'admin::user',
  tableName: 'admin_users',
  singularName: 'user',
  attributes: {
    id: { type: 'increments', columnName: 'id' },
  },
};

const buildMigrationDb = (
  options: { includeTags?: boolean; articleAttributes?: typeof articleAttributes } = {}
): Database => {
  const attributes = options.articleAttributes ?? articleAttributes;
  const meta = { ...articleMeta, attributes };

  return withMetadata({
    get(uid: string) {
      if (uid === ARTICLE_UID) {
        return meta;
      }
      if (options.includeTags && uid === TAG_UID) {
        return tagMeta;
      }
      if (uid === 'admin::user') {
        return adminUserMeta;
      }
      return null;
    },
    values: () => (options.includeTags ? [meta, tagMeta] : [meta]),
  });
};

const setupStrapi = (
  db: Database,
  options: { includeTags?: boolean; articleAttributes?: typeof articleAttributes } = {}
) => {
  const attributes = options.articleAttributes ?? articleAttributes;

  global.strapi = {
    log: { info: vi.fn(), warn: vi.fn() },
    getModel(uid: string) {
      if (uid === ARTICLE_UID) {
        return {
          uid: ARTICLE_UID,
          options: { draftAndPublish: true },
          attributes,
        };
      }
      if (options.includeTags && uid === TAG_UID) {
        return {
          uid: TAG_UID,
          options: {},
          attributes: tagAttributes,
        };
      }
      if (uid === 'admin::user') {
        return {
          uid: 'admin::user',
          options: {},
          attributes: adminUserMeta.attributes,
        };
      }
      return null;
    },
    contentTypes: {
      [ARTICLE_UID]: {
        uid: ARTICLE_UID,
        options: { draftAndPublish: true },
        attributes,
      },
      ...(options.includeTags
        ? {
            [TAG_UID]: {
              uid: TAG_UID,
              options: {},
              attributes: tagAttributes,
            },
          }
        : {}),
    },
    components: {},
    plugins: {},
    db,
    localization: createLocalizationService(),
  } as any;
};

const buildArticleOwnsTagsMigrationDb = (): Database => {
  const articleMetaOwns = { ...articleMeta, attributes: articleOwnsTagsAttributes };
  const tagMetaMapped = { ...tagMeta, attributes: tagMappedByAttributes };

  return withMetadata({
    get(uid: string) {
      if (uid === ARTICLE_UID) {
        return articleMetaOwns;
      }
      if (uid === TAG_UID) {
        return tagMetaMapped;
      }
      if (uid === 'admin::user') {
        return adminUserMeta;
      }
      return null;
    },
    values: () => [articleMetaOwns, tagMetaMapped],
  });
};

const setupArticleOwnsTagsStrapi = (db: Database) => {
  global.strapi = {
    log: { info: vi.fn(), warn: vi.fn() },
    getModel(uid: string) {
      if (uid === ARTICLE_UID) {
        return {
          uid: ARTICLE_UID,
          options: { draftAndPublish: true },
          attributes: articleOwnsTagsAttributes,
        };
      }
      if (uid === TAG_UID) {
        return {
          uid: TAG_UID,
          options: {},
          attributes: tagMappedByAttributes,
        };
      }
      if (uid === 'admin::user') {
        return {
          uid: 'admin::user',
          options: {},
          attributes: adminUserMeta.attributes,
        };
      }
      return null;
    },
    contentTypes: {
      [ARTICLE_UID]: {
        uid: ARTICLE_UID,
        options: { draftAndPublish: true },
        attributes: articleOwnsTagsAttributes,
      },
      [TAG_UID]: {
        uid: TAG_UID,
        options: {},
        attributes: tagMappedByAttributes,
      },
    },
    components: {},
    plugins: {},
    db,
    localization: createLocalizationService(),
  } as any;
};

const runDiscardDraftsMigration = async (db: Database) => {
  await database.transaction(async ({ trx }) => {
    await discardDocumentDrafts.up(trx, db);
  });
};

const getArticleTagOrder = (articleId: unknown) =>
  selectRows(
    sql`select ${sql.identifier('tag_id')}, ${sql.identifier('article_order')} from ${database.table(
      JOIN_TABLE
    )} where ${equals({ article_id: articleId })} order by ${sql.identifier('article_order')} asc`
  );

const getDraftArticleTagOrder = async () => {
  const draftArticle = await selectFirst('articles', isNull('published_at'));

  return getArticleTagOrder(draftArticle.id);
};

describe('5.0.0-discard-drafts migration', () => {
  beforeAll(async () => {
    await database.execute(
      `create table articles (
        id integer primary key autoincrement not null,
        document_id varchar(255),
        title varchar(255),
        published_at bigint,
        locale varchar(255),
        created_at bigint,
        updated_at bigint,
        created_by_id integer,
        updated_by_id integer
      )`
    );

    setupStrapi(buildMigrationDb());
  });

  afterAll(async () => {
    await database.destroy();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('copyPublishedEntriesToDraft', () => {
    beforeEach(async () => {
      await deleteRows('articles');
      await insertRows('articles', {
        id: 1,
        document_id: 'doc1',
        title: 'test1',
        published_at: 1779746177147,
        created_at: 1,
        updated_at: 1,
        created_by_id: 1,
        updated_by_id: 1,
      });
    });

    it('copies join-column creator fields onto cloned draft rows (with i18n localizations virtual relation)', async () => {
      const db = buildMigrationDb({ articleAttributes: articleAttributesBase });
      setupStrapi(db, { articleAttributes: articleAttributesBase });

      await runDiscardDraftsMigration(db);

      const published = await selectFirst('articles', isNotNull('published_at'));
      const draft = await selectFirst('articles', isNull('published_at'));

      expect(published?.created_by_id).toBe(1);
      expect(published?.updated_by_id).toBe(1);
      expect(draft?.document_id).toBe('doc1');
      expect(draft?.created_by_id).toBe(1);
      expect(draft?.updated_by_id).toBe(1);
    });
  });

  describe('relation order when non-DP entries relate to DP entries', () => {
    beforeAll(async () => {
      await database.execute(
        `create table tags (
          id integer primary key autoincrement not null,
          document_id varchar(255),
          name varchar(255)
        )`
      );

      await database.execute(
        `create table ${JOIN_TABLE} (
          id integer primary key autoincrement not null,
          tag_id integer,
          article_id integer,
          tag_order float,
          article_order float
        )`
      );
    });

    beforeEach(async () => {
      await deleteRows(JOIN_TABLE);
      await deleteRows('tags');
      await deleteRows('articles');

      await insertRows('articles', {
        id: 1,
        document_id: 'doc1',
        title: 'published article',
        published_at: 1779746177147,
        created_at: 1,
        updated_at: 1,
      });

      await insertRows('tags', [
        { id: 10, document_id: 'tag-a', name: 'A' },
        { id: 20, document_id: 'tag-b', name: 'B' },
        { id: 30, document_id: 'tag-c', name: 'C' },
      ]);

      // Non-DP tags relate to published article in intentional order: B (20), C (30), A (10)
      await insertRows(JOIN_TABLE, [
        { tag_id: 10, article_id: 1, tag_order: 3, article_order: 3 },
        { tag_id: 20, article_id: 1, tag_order: 1, article_order: 1 },
        { tag_id: 30, article_id: 1, tag_order: 2, article_order: 2 },
      ]);
    });

    it('preserves inverse relation order on draft targets cloned from published entries (#24469)', async () => {
      const db = buildMigrationDb({ includeTags: true });
      setupStrapi(db, { includeTags: true });

      await runDiscardDraftsMigration(db);

      const publishedRelations = await getArticleTagOrder(1);

      const draftRelations = await getDraftArticleTagOrder();

      expect(publishedRelations.map((row) => row.tag_id)).toEqual([20, 30, 10]);
      expect(draftRelations.map((row) => row.tag_id)).toEqual([20, 30, 10]);
      expect(draftRelations.map((row) => row.article_order)).toEqual([1, 2, 3]);
    });

    it('preserves inverse relation order when only owner-side order was set in v4 (#24469)', async () => {
      await deleteRows(JOIN_TABLE);
      // v4 legacy rows: tag_order set from owner side, article_order null on inverse
      await insertRows(JOIN_TABLE, [
        { tag_id: 10, article_id: 1, tag_order: 3, article_order: null },
        { tag_id: 20, article_id: 1, tag_order: 1, article_order: null },
        { tag_id: 30, article_id: 1, tag_order: 2, article_order: null },
      ]);

      const db = buildMigrationDb({ includeTags: true });
      setupStrapi(db, { includeTags: true });

      await runDiscardDraftsMigration(db);

      const draftRelations = await getDraftArticleTagOrder();

      expect(draftRelations.map((row) => row.tag_id)).toEqual([20, 30, 10]);
    });

    it('preserves relation order when DP entry owns the relation to non-DP targets (#24469)', async () => {
      const db = buildArticleOwnsTagsMigrationDb();
      setupArticleOwnsTagsStrapi(db);

      await deleteRows(JOIN_TABLE);
      // Article owns relation: article_order is source-side order (B, C, A)
      await insertRows(JOIN_TABLE, [
        { tag_id: 10, article_id: 1, article_order: 3, tag_order: 3 },
        { tag_id: 20, article_id: 1, article_order: 1, tag_order: 1 },
        { tag_id: 30, article_id: 1, article_order: 2, tag_order: 2 },
      ]);

      await runDiscardDraftsMigration(db);

      const draftRelations = await getDraftArticleTagOrder();

      expect(draftRelations.map((row) => row.tag_id)).toEqual([20, 30, 10]);
    });

    it('preserves owner-side order when only inverse order was set in v4 (#24469)', async () => {
      const db = buildArticleOwnsTagsMigrationDb();
      setupArticleOwnsTagsStrapi(db);

      await deleteRows(JOIN_TABLE);
      // Article owns relation: tag_order set on inverse side, article_order null on source side
      await insertRows(JOIN_TABLE, [
        { tag_id: 10, article_id: 1, article_order: null, tag_order: 3 },
        { tag_id: 20, article_id: 1, article_order: null, tag_order: 1 },
        { tag_id: 30, article_id: 1, article_order: null, tag_order: 2 },
      ]);

      await runDiscardDraftsMigration(db);

      const draftRelations = await getDraftArticleTagOrder();

      expect(draftRelations.map((row) => row.tag_id)).toEqual([20, 30, 10]);
      expect(draftRelations.map((row) => row.article_order)).toEqual([1, 2, 3]);
    });

    it('falls back to source id tie-breaker when both order columns are null', async () => {
      await deleteRows(JOIN_TABLE);
      await insertRows(JOIN_TABLE, [
        { tag_id: 30, article_id: 1, tag_order: null, article_order: null },
        { tag_id: 10, article_id: 1, tag_order: null, article_order: null },
        { tag_id: 20, article_id: 1, tag_order: null, article_order: null },
      ]);

      const db = buildMigrationDb({ includeTags: true });
      setupStrapi(db, { includeTags: true });

      await runDiscardDraftsMigration(db);

      const draftRelations = await getDraftArticleTagOrder();

      // No order values → sort by tag_id (tieBreakerColumn)
      expect(draftRelations.map((row) => row.tag_id)).toEqual([10, 20, 30]);
      expect(draftRelations.map((row) => row.article_order)).toEqual([1, 2, 3]);
    });

    it('uses source id tie-breaker when fallback order values are duplicated', async () => {
      await deleteRows(JOIN_TABLE);
      // Same tag_order on every row → article_order must be derived via tag_id
      await insertRows(JOIN_TABLE, [
        { tag_id: 30, article_id: 1, tag_order: 1, article_order: null },
        { tag_id: 10, article_id: 1, tag_order: 1, article_order: null },
        { tag_id: 20, article_id: 1, tag_order: 1, article_order: null },
      ]);

      const db = buildMigrationDb({ includeTags: true });
      setupStrapi(db, { includeTags: true });

      await runDiscardDraftsMigration(db);

      const draftRelations = await getDraftArticleTagOrder();

      expect(draftRelations.map((row) => row.tag_id)).toEqual([10, 20, 30]);
      expect(draftRelations.map((row) => row.article_order)).toEqual([1, 2, 3]);
    });

    it('no-ops relation cloning when the published entry has no relations', async () => {
      await deleteRows(JOIN_TABLE);

      const db = buildMigrationDb({ includeTags: true });
      setupStrapi(db, { includeTags: true });

      await runDiscardDraftsMigration(db);

      const draftArticle = await selectFirst('articles', isNull('published_at'));
      const draftRelations = await getArticleTagOrder(draftArticle.id);
      const publishedRelations = await getArticleTagOrder(1);

      expect(draftArticle?.document_id).toBe('doc1');
      expect(publishedRelations).toHaveLength(0);
      expect(draftRelations).toHaveLength(0);
    });
  });
});
