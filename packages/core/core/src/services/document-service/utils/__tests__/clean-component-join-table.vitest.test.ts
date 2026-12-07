import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import { Database, drizzleOrm } from '@strapi/database';
import type { UID } from '@strapi/types';

import { transformContentTypesToModels } from '../../../../utils/transform-content-types-to-models';
import { cleanComponentJoinTable } from '../clean-component-join-table';

const { asc } = drizzleOrm;

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const LABEL_UID: UID.ContentType = 'api::label.label';

const contentTypes: Record<string, any> = {
  [ARTICLE_UID]: {
    uid: ARTICLE_UID,
    modelType: 'contentType',
    modelName: 'article',
    collectionName: 'articles',
    options: { draftAndPublish: true },
    attributes: {
      publishedAt: { type: 'datetime' },
      tags: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
      labels: { type: 'relation', relation: 'manyToMany', target: LABEL_UID },
    },
  },
  [TAG_UID]: {
    uid: TAG_UID,
    modelType: 'contentType',
    modelName: 'tag',
    collectionName: 'tags',
    options: { draftAndPublish: true },
    attributes: { publishedAt: { type: 'datetime' } },
  },
  [LABEL_UID]: {
    uid: LABEL_UID,
    modelType: 'contentType',
    modelName: 'label',
    collectionName: 'labels',
    options: { draftAndPublish: false },
    attributes: {},
  },
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-clean-component-join-table-'));
let dbCount = 0;
let db: Database;

const PUBLISHED_AT = '2024-01-01 00:00:00.000';

/**
 * Tag t: draft 1, published 2. Tag u: draft 3, published 4. Tag v: draft 5 only.
 * Article 10 links to both versions of t (the link to 2 is a ghost), to the draft of u, and to v.
 * Article 11 links to the published version of t only.
 */
const seed = async () => {
  await db.insertInBatches('articles', [
    { id: 10, document_id: 'a', published_at: null },
    { id: 11, document_id: 'b', published_at: null },
  ]);
  await db.insertInBatches('tags', [
    { id: 1, document_id: 't', published_at: null },
    { id: 2, document_id: 't', published_at: PUBLISHED_AT },
    { id: 3, document_id: 'u', published_at: null },
    { id: 4, document_id: 'u', published_at: PUBLISHED_AT },
    { id: 5, document_id: 'v', published_at: null },
  ]);
  await db.insertInBatches('labels', [{ id: 1 }, { id: 2 }]);
  await db.insertInBatches('articles_tags_lnk', [
    { id: 1, article_id: 10, tag_id: 1, tag_ord: 1 },
    { id: 2, article_id: 10, tag_id: 2, tag_ord: 2 },
    { id: 3, article_id: 10, tag_id: 3, tag_ord: 3 },
    { id: 4, article_id: 10, tag_id: 5, tag_ord: 4 },
    { id: 5, article_id: 11, tag_id: 2, tag_ord: 1 },
  ]);
  await db.insertInBatches('articles_labels_lnk', [
    { id: 1, article_id: 10, label_id: 1, label_ord: 1 },
    { id: 2, article_id: 10, label_id: 2, label_ord: 2 },
  ]);
};

const linkIds = async (tableName: string) => {
  const table = db.table(tableName) as any;
  const rows = await db.drizzle().select({ id: table.id }).from(table).orderBy(asc(table.id));
  return rows.map(({ id }: { id: number }) => id);
};

const relationOf = (attribute: string) => db.metadata.get(ARTICLE_UID).attributes[attribute];

describe('cleanComponentJoinTable', () => {
  beforeEach(async () => {
    dbCount += 1;
    db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: path.join(tmpDir, `clean-${dbCount}.db`) },
        useNullAsDefault: true,
      },
      settings: { runMigrations: false, migrations: { dir: path.join(tmpDir, 'migrations') } },
    } as any);

    const models = transformContentTypesToModels(
      Object.values(contentTypes),
      db.metadata.identifiers
    );
    await db.init({ models });
    await db.schema.create();

    global.strapi = { db, contentTypes, components: {} } as any;

    await seed();
  });

  afterEach(async () => {
    await db.destroy();
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('removes the links to the published version of a target the source also links in draft', async () => {
    const removed = await cleanComponentJoinTable(
      db,
      'articles_tags_lnk',
      relationOf('tags'),
      db.metadata.get(ARTICLE_UID)
    );

    expect(removed).toBe(1);
    expect(await linkIds('articles_tags_lnk')).toEqual([1, 3, 4, 5]);
  });

  it('keeps the links to targets without draft & publish', async () => {
    const removed = await cleanComponentJoinTable(
      db,
      'articles_labels_lnk',
      relationOf('labels'),
      db.metadata.get(ARTICLE_UID)
    );

    expect(removed).toBe(0);
    expect(await linkIds('articles_labels_lnk')).toEqual([1, 2]);
  });

  it('removes nothing when the join table cannot be read', async () => {
    const removed = await cleanComponentJoinTable(
      db,
      'missing_lnk',
      relationOf('tags'),
      db.metadata.get(ARTICLE_UID)
    );

    expect(removed).toBe(0);
    expect(await linkIds('articles_tags_lnk')).toEqual([1, 2, 3, 4, 5]);
  });
});
