import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { Database } from '@strapi/database';
import { buildPublicationFilterWhere, type PublicationFilterMode } from '@strapi/utils';

import { transformContentTypesToModels } from '../../../utils/transform-content-types-to-models';
import {
  buildPublicationFilterCondition,
  getPublicationFilterCondition,
} from '../publication-filter';

/**
 * The publication filter subqueries, built with Drizzle, select the same rows as the Knex builder
 * they replace (`buildPublicationFilterWhere` in @strapi/utils), on a real SQLite database and on
 * both query engines.
 */

const ARTICLE_UID = 'api::article.article';
const PAGE_UID = 'api::page.page';
const PLAIN_UID = 'api::plain.plain';

const systemAttributes = {
  createdAt: { type: 'datetime' },
  updatedAt: { type: 'datetime' },
  publishedAt: { type: 'datetime' },
};

const contentTypes: Record<string, any> = {
  // localized: versions pair on (documentId, locale)
  [ARTICLE_UID]: {
    uid: ARTICLE_UID,
    modelType: 'contentType',
    modelName: 'article',
    collectionName: 'pf_articles',
    options: { draftAndPublish: true },
    attributes: { title: { type: 'string' }, locale: { type: 'string' }, ...systemAttributes },
  },
  // not localized: versions pair on documentId
  [PAGE_UID]: {
    uid: PAGE_UID,
    modelType: 'contentType',
    modelName: 'page',
    collectionName: 'pf_pages',
    options: { draftAndPublish: true },
    attributes: { title: { type: 'string' }, ...systemAttributes },
  },
  [PLAIN_UID]: {
    uid: PLAIN_UID,
    modelType: 'contentType',
    modelName: 'plain',
    collectionName: 'pf_plains',
    options: { draftAndPublish: false },
    attributes: { title: { type: 'string' }, createdAt: { type: 'datetime' } },
  },
};

const MODES: PublicationFilterMode[] = [
  'never-published',
  'has-published-version',
  'modified',
  'unmodified',
  'never-published-document',
  'has-published-version-document',
  'published-without-draft',
  'published-with-draft',
];

const at = (minute: number) => new Date(Date.UTC(2024, 0, 1, 0, minute));

type Version = {
  title: string;
  documentId: string;
  locale?: string | null;
  published: boolean;
  updatedAt: Date;
};

// every situation each mode tells apart
const articleVersions: Version[] = [
  // a: en never published; fr published and unmodified
  { title: 'a-en-draft', documentId: 'a', locale: 'en', published: false, updatedAt: at(1) },
  { title: 'a-fr-draft', documentId: 'a', locale: 'fr', published: false, updatedAt: at(1) },
  { title: 'a-fr-pub', documentId: 'a', locale: 'fr', published: true, updatedAt: at(1) },
  // b: en modified since publication
  { title: 'b-en-draft', documentId: 'b', locale: 'en', published: false, updatedAt: at(5) },
  { title: 'b-en-pub', documentId: 'b', locale: 'en', published: true, updatedAt: at(2) },
  // c: published without a draft
  { title: 'c-en-pub', documentId: 'c', locale: 'en', published: true, updatedAt: at(3) },
  // d: null locales pair with each other, not with 'en'
  { title: 'd-null-draft', documentId: 'd', locale: null, published: false, updatedAt: at(2) },
  { title: 'd-null-pub', documentId: 'd', locale: null, published: true, updatedAt: at(4) },
  { title: 'd-en-draft', documentId: 'd', locale: 'en', published: false, updatedAt: at(9) },
  // e: never published at all
  { title: 'e-en-draft', documentId: 'e', locale: 'en', published: false, updatedAt: at(1) },
];

const pageVersions: Version[] = [
  { title: 'a-draft', documentId: 'a', published: false, updatedAt: at(1) },
  { title: 'b-draft', documentId: 'b', published: false, updatedAt: at(7) },
  { title: 'b-pub', documentId: 'b', published: true, updatedAt: at(3) },
  { title: 'c-draft', documentId: 'c', published: false, updatedAt: at(3) },
  { title: 'c-pub', documentId: 'c', published: true, updatedAt: at(3) },
  { title: 'd-pub', documentId: 'd', published: true, updatedAt: at(3) },
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-publication-filter-'));
const databases: Database[] = [];
let dbCount = 0;

afterAll(async () => {
  await Promise.all(databases.map((db) => db.destroy()));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const setup = async (engine: 'knex' | 'drizzle') => {
  dbCount += 1;
  const db = new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: path.join(tmpDir, `publication-filter-${dbCount}.db`) },
      useNullAsDefault: true,
    },
    settings: { engine, runMigrations: false, migrations: { dir: path.join(tmpDir, 'm') } },
  } as any);
  databases.push(db);

  await db.init({
    models: transformContentTypesToModels(Object.values(contentTypes), db.metadata.identifiers),
  });
  await db.schema.create();

  global.strapi = { db, getModel: (uid: string) => contentTypes[uid] } as any;

  const seed = async (uid: string, versions: Version[]) => {
    for (const { published, ...version } of versions) {
      await db.query(uid as any).create({
        data: { ...version, publishedAt: published ? version.updatedAt : null },
      });
    }
  };
  await seed(ARTICLE_UID, articleVersions);
  await seed(PAGE_UID, pageVersions);
  await db.query(PLAIN_UID as any).create({ data: { title: 'plain' } });

  return db;
};

const titles = async (db: Database, uid: string, where: Record<string, unknown> | null) => {
  const rows = await db.query(uid as any).findMany({ where: where ?? {}, orderBy: { id: 'asc' } });
  return rows.map((row: { title: string }) => row.title);
};

describe.each(['knex', 'drizzle'] as const)('publication filter on the %s engine', (engine) => {
  it.each([ARTICLE_UID, PAGE_UID])(
    'selects the same rows as the Knex builder for every mode (%s)',
    async (uid) => {
      const db = await setup(engine);
      const meta = db.metadata.get(uid);
      const model = contentTypes[uid];
      let matched = 0;

      for (const mode of MODES) {
        for (const status of ['draft', 'published'] as const) {
          // the status is applied by the caller, next to the publication filter
          const statusWhere = { publishedAt: status === 'draft' ? null : { $notNull: true } };

          const knexCondition = buildPublicationFilterWhere(
            db.connection,
            meta,
            model,
            mode,
            status
          );
          const condition = buildPublicationFilterCondition(db, meta, model, mode, status);

          const expected = await titles(db, uid, { $and: [statusWhere, knexCondition] });
          const actual = await titles(db, uid, { $and: [statusWhere, condition] });

          expect({ mode, status, titles: actual }).toEqual({ mode, status, titles: expected });
          matched += actual.length;
        }
      }

      // the data covers the modes: not every filter is empty
      expect(matched).toBeGreaterThan(0);
    }
  );

  it('pairs localized versions on locale, null locales included', async () => {
    const db = await setup(engine);
    const where = (mode: PublicationFilterMode, status: 'draft' | 'published') => ({
      $and: [
        { publishedAt: status === 'draft' ? null : { $notNull: true } },
        getPublicationFilterCondition(ARTICLE_UID, mode, status),
      ],
    });

    expect(await titles(db, ARTICLE_UID, where('never-published', 'draft'))).toEqual([
      'a-en-draft',
      'd-en-draft',
      'e-en-draft',
    ]);
    expect(await titles(db, ARTICLE_UID, where('modified', 'draft'))).toEqual(['b-en-draft']);
    expect(await titles(db, ARTICLE_UID, where('unmodified', 'published'))).toEqual([
      'a-fr-pub',
      'd-null-pub',
    ]);
    expect(await titles(db, ARTICLE_UID, where('never-published-document', 'draft'))).toEqual([
      'e-en-draft',
    ]);
    expect(await titles(db, ARTICLE_UID, where('published-without-draft', 'published'))).toEqual([
      'c-en-pub',
    ]);
    expect(await titles(db, ARTICLE_UID, where('published-with-draft', 'draft'))).toEqual([]);
  });

  it('returns null for a content type without draft & publish', async () => {
    await setup(engine);

    expect(getPublicationFilterCondition(PLAIN_UID as any, 'modified', 'draft')).toBeNull();
  });
});
