/**
 * Runs `getCountDocuments` on a real SQLite database, on both query engines, to check the SQL
 * that classifies the documents.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '@strapi/database';

import { createHomepageService } from '../homepage';

const ARTICLE_UID = 'api::article.article';
const PAGE_UID = 'api::page.page';

const contentTypes = {
  [ARTICLE_UID]: {
    uid: ARTICLE_UID,
    collectionName: 'hp_articles',
    info: { displayName: 'Article' },
    kind: 'collectionType',
    options: { draftAndPublish: true },
    attributes: { title: { type: 'string' } },
  },
  [PAGE_UID]: {
    uid: PAGE_UID,
    collectionName: 'hp_pages',
    info: { displayName: 'Page' },
    kind: 'collectionType',
    options: { draftAndPublish: false },
    attributes: { title: { type: 'string' } },
  },
};

const documentAttributes = {
  id: { type: 'increments' },
  documentId: { type: 'string' },
  title: { type: 'string' },
  locale: { type: 'string' },
  updatedAt: { type: 'datetime' },
  publishedAt: { type: 'datetime' },
};

const models = [
  {
    uid: 'strapi::core-store',
    tableName: 'strapi_core_store_settings',
    singularName: 'core-store',
    attributes: {
      id: { type: 'increments' },
      key: { type: 'string' },
      value: { type: 'text' },
    },
  },
  {
    uid: ARTICLE_UID,
    tableName: 'hp_articles',
    singularName: 'article',
    attributes: documentAttributes,
  },
  { uid: PAGE_UID, tableName: 'hp_pages', singularName: 'page', attributes: documentAttributes },
];

const TABLES = ['hp_articles', 'hp_pages', 'strapi_core_store_settings', 'strapi_database_schema'];

const at = (day: number) => new Date(Date.UTC(2026, 0, day));

const countDocuments = async (dir: string, engine: 'knex' | 'drizzle') => {
  const db = new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: path.join(dir, `${engine}.db`) },
      useNullAsDefault: true,
    },
    settings: { engine, forceMigration: true, migrations: { dir: path.join(dir, 'migrations') } },
    logger: { debug() {}, info() {}, warn() {}, error: console.error },
  } as any);
  await db.init({ models: models as any });
  (global as any).strapi = { db };

  try {
    for (const table of TABLES) {
      await db.connection.schema.dropTableIfExists(table);
    }
    await db.schema.sync();

    const articles = [
      // Never published: draft
      { documentId: 'a1', updatedAt: at(1), publishedAt: null },
      // Published, not changed since: published
      { documentId: 'a2', updatedAt: at(2), publishedAt: null },
      { documentId: 'a2', updatedAt: at(2), publishedAt: at(2) },
      // Changed since it was published: modified
      { documentId: 'a3', updatedAt: at(5), publishedAt: null },
      { documentId: 'a3', updatedAt: at(3), publishedAt: at(3) },
      // Published, in two locales
      { documentId: 'a4', locale: 'en', updatedAt: at(4), publishedAt: null },
      { documentId: 'a4', locale: 'en', updatedAt: at(4), publishedAt: at(4) },
      { documentId: 'a4', locale: 'fr', updatedAt: at(4), publishedAt: null },
      { documentId: 'a4', locale: 'fr', updatedAt: at(4), publishedAt: at(4) },
    ];
    for (const row of articles) {
      await db
        .queryBuilder(ARTICLE_UID)
        .insert({ title: 'Article', locale: 'en', ...row })
        .execute();
    }

    // Without draft and publish, every document counts as published, once
    for (const [documentId, locale] of [
      ['p1', 'en'],
      ['p2', 'en'],
      ['p2', 'fr'],
    ]) {
      await db
        .queryBuilder(PAGE_UID)
        .insert({ documentId, locale, title: 'Page', updatedAt: at(1) })
        .execute();
    }

    const strapi = {
      db,
      contentTypes,
      contentType: (uid: keyof typeof contentTypes) => contentTypes[uid],
      service: jest.fn(() => ({
        findMany: jest.fn(async () => [{ subject: ARTICLE_UID }, { subject: PAGE_UID }]),
      })),
      requestContext: {
        get: jest.fn(() => ({ state: { user: { id: 1 }, userAbility: {} } })),
      },
      plugin: jest.fn(() => ({
        service: jest.fn(() => ({
          create: jest.fn(() => ({ cannot: { read: jest.fn(() => false) } })),
        })),
      })),
      log: { warn: jest.fn() },
    };

    return await createHomepageService({ strapi } as any).getCountDocuments();
  } finally {
    await db.destroy();
  }
};

describe('homepage service getCountDocuments on SQLite', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-homepage-count-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test.each(['knex', 'drizzle'] as const)(
    'Classifies each document once on the %s engine',
    async (engine) => {
      await expect(countDocuments(dir, engine)).resolves.toEqual({
        draft: 1,
        published: 2 + 2,
        modified: 1,
      });
    }
  );
});
