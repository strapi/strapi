import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { Database, drizzleOrm } from '@strapi/database';
import type { UID } from '@strapi/types';

import { transformContentTypesToModels } from '../../../../utils/transform-content-types-to-models';
import { load, sync } from '../self-referential-relations';

const { asc } = drizzleOrm;

const CATEGORY_UID: UID.ContentType = 'api::category.category';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const LINK_TABLE = 'categories_related_lnk';

const contentTypes: Record<string, any> = {
  [CATEGORY_UID]: {
    uid: CATEGORY_UID,
    modelType: 'contentType',
    modelName: 'category',
    collectionName: 'categories',
    options: { draftAndPublish: true },
    attributes: {
      name: { type: 'string' },
      locale: { type: 'string' },
      publishedAt: { type: 'datetime' },
      // self-referential: the only attribute load() captures
      related: { type: 'relation', relation: 'manyToMany', target: CATEGORY_UID },
      // bidirectional self-relation: only its owning side is captured
      parent: {
        type: 'relation',
        relation: 'manyToOne',
        target: CATEGORY_UID,
        inversedBy: 'children',
      },
      children: {
        type: 'relation',
        relation: 'oneToMany',
        target: CATEGORY_UID,
        mappedBy: 'parent',
      },
      // relation to another type: skipped
      tags: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
    },
  },
  [TAG_UID]: {
    uid: TAG_UID,
    modelType: 'contentType',
    modelName: 'tag',
    collectionName: 'tags',
    options: { draftAndPublish: false },
    attributes: { name: { type: 'string' } },
  },
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-self-referential-relations-'));
let dbCount = 0;
let db: Database;

const PUBLISHED_AT = '2024-01-01 00:00:00.000';

/**
 * Documents a, b, c, d in locale en:
 * - a: draft 1, published 2
 * - b: draft 3, published 4
 * - c: draft 5 (never published)
 * - d: draft 7, published 8
 * Draft links of `related`: 1→1, 1→3 (ord 2), 1→5, 3→1 (ord 4), 7→3. Published links: 2→4.
 * Draft links of `parent`: 1→3. Draft link to a tag: 1→tag 1.
 */
const seed = async () => {
  const categories = db.table('categories') as any;
  await db
    .drizzle()
    .insert(categories)
    .values([
      { id: 1, document_id: 'a', locale: 'en', published_at: null },
      { id: 2, document_id: 'a', locale: 'en', published_at: PUBLISHED_AT },
      { id: 3, document_id: 'b', locale: 'en', published_at: null },
      { id: 4, document_id: 'b', locale: 'en', published_at: PUBLISHED_AT },
      { id: 5, document_id: 'c', locale: 'en', published_at: null },
      { id: 7, document_id: 'd', locale: 'en', published_at: null },
      { id: 8, document_id: 'd', locale: 'en', published_at: PUBLISHED_AT },
    ]);
  await db
    .drizzle()
    .insert(db.table('tags') as any)
    .values([{ id: 1, name: 'tag' }]);
  await db.insertInBatches(LINK_TABLE, [
    { id: 1, category_id: 1, inv_category_id: 1, category_ord: 1 },
    { id: 2, category_id: 1, inv_category_id: 3, category_ord: 2 },
    { id: 3, category_id: 1, inv_category_id: 5, category_ord: 3 },
    { id: 4, category_id: 3, inv_category_id: 1, category_ord: 4 },
    { id: 5, category_id: 7, inv_category_id: 3, category_ord: 5 },
    { id: 6, category_id: 2, inv_category_id: 4, category_ord: 6 },
  ]);
  await db.insertInBatches('categories_parent_lnk', [
    { id: 1, category_id: 1, inv_category_id: 3, category_ord: 1 },
  ]);
  await db.insertInBatches('categories_tags_lnk', [
    { id: 1, category_id: 1, tag_id: 1, tag_ord: 1 },
  ]);
};

/** A new version of the given document, as publish or discard creates it */
const createVersion = async (id: number, documentId: string, publishedAt: string | null) => {
  await db
    .drizzle()
    .insert(db.table('categories') as any)
    .values({ id, document_id: documentId, locale: 'en', published_at: publishedAt });
};

const linkRows = async (tableName = LINK_TABLE) => {
  const table = db.table(tableName) as any;
  const rows = await db
    .drizzle()
    .select({
      source: table.category_id,
      target: table.inv_category_id,
      order: table.category_ord,
    })
    .from(table)
    .orderBy(asc(table.category_id), asc(table.inv_category_id));
  return rows;
};

const relationsOf = (data: Awaited<ReturnType<typeof load>>) =>
  data.map(({ joinTable, relations, remap }) => ({
    table: joinTable.name,
    remap,
    relations: relations.map((relation) => omitId(relation)),
  }));

const omitId = ({ id, ...rest }: Record<string, unknown>) => rest;

describe('self-referential-relations', () => {
  beforeEach(async () => {
    dbCount += 1;
    db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: path.join(tmpDir, `self-referential-${dbCount}.db`) },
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

  describe('load', () => {
    it('captures the self-referential links of the published entries, mapped to published counterparts', async () => {
      const result = await load(CATEGORY_UID, [{ id: 1, locale: 'en' }], 'published');

      expect(relationsOf(result)).toEqual([
        // both sides are being published
        {
          table: LINK_TABLE,
          remap: { source: true, target: true },
          relations: [{ category_id: 1, inv_category_id: 1, category_ord: 1 }],
        },
        // the target is mapped to its published version; c (5) has none, so its link is dropped
        {
          table: LINK_TABLE,
          remap: { source: true, target: false },
          relations: [{ category_id: 1, inv_category_id: 4, category_ord: 2 }],
        },
        // the source is mapped to its published version
        {
          table: LINK_TABLE,
          remap: { source: false, target: true },
          relations: [{ category_id: 4, inv_category_id: 1, category_ord: 4 }],
        },
        // owning side of the bidirectional relation, not its mappedBy inverse
        {
          table: 'categories_parent_lnk',
          remap: { source: true, target: false },
          relations: [{ category_id: 1, inv_category_id: 4, category_ord: 1 }],
        },
      ]);
    });

    it('maps the other side to draft counterparts when discarding', async () => {
      const result = await load(CATEGORY_UID, [{ id: 2, locale: 'en' }], 'draft');

      expect(relationsOf(result)).toEqual([
        {
          table: LINK_TABLE,
          remap: { source: true, target: false },
          relations: [{ category_id: 2, inv_category_id: 3, category_ord: 6 }],
        },
      ]);
    });

    it('maps the source of links to a draft-only entry, and captures nothing for unlinked entries', async () => {
      const result = await load(CATEGORY_UID, [{ id: 5, locale: 'en' }], 'published');

      // 1→5 links to c from the draft of a, which is mapped to a's published version 2
      expect(relationsOf(result)).toEqual([
        {
          table: LINK_TABLE,
          remap: { source: false, target: true },
          relations: [{ category_id: 2, inv_category_id: 5, category_ord: 3 }],
        },
      ]);

      expect(await load(CATEGORY_UID, [{ id: 99, locale: 'en' }], 'published')).toEqual([]);
    });
  });

  describe('sync', () => {
    it('remaps the captured links to the new versions and inserts them', async () => {
      const relationData = await load(CATEGORY_UID, [{ id: 1, locale: 'en' }], 'published');

      // publish replaces the published version 2 of a with a new version 9
      await createVersion(9, 'a', PUBLISHED_AT);
      await sync([{ id: 1, locale: 'en' }], [{ id: 9, locale: 'en' }], relationData);

      expect(await linkRows()).toEqual([
        { source: 1, target: 1, order: 1 },
        { source: 1, target: 3, order: 2 },
        { source: 1, target: 5, order: 3 },
        { source: 2, target: 4, order: 6 },
        { source: 3, target: 1, order: 4 },
        { source: 4, target: 9, order: 4 },
        { source: 7, target: 3, order: 5 },
        { source: 9, target: 4, order: 2 },
        { source: 9, target: 9, order: 1 },
      ]);
      expect(await linkRows('categories_parent_lnk')).toEqual([
        { source: 1, target: 3, order: 1 },
        { source: 9, target: 4, order: 1 },
      ]);
    });

    it('handles multiple locales', async () => {
      const relationData = [
        {
          joinTable: db.metadata.get(CATEGORY_UID).attributes.related.joinTable,
          relations: [
            { id: 1, category_id: 1, inv_category_id: 1, category_ord: 1 },
            { id: 2, category_id: 3, inv_category_id: 3, category_ord: 2 },
          ],
        },
      ] as Parameters<typeof sync>[2];

      await createVersion(9, 'a', PUBLISHED_AT);
      await createVersion(10, 'b', PUBLISHED_AT);
      await sync(
        [
          { id: 1, locale: 'en' },
          { id: 3, locale: 'fr' },
        ],
        [
          { id: 9, locale: 'en' },
          { id: 10, locale: 'fr' },
        ],
        relationData
      );

      const rows = await linkRows();
      expect(rows).toContainEqual({ source: 9, target: 9, order: 1 });
      expect(rows).toContainEqual({ source: 10, target: 10, order: 2 });
    });

    it('skips links whose remapped side has no new version', async () => {
      const relationData = [
        {
          joinTable: db.metadata.get(CATEGORY_UID).attributes.related.joinTable,
          relations: [{ id: 2, category_id: 1, inv_category_id: 3, category_ord: 2 }],
        },
      ] as Parameters<typeof sync>[2];
      const before = await linkRows();

      await createVersion(9, 'a', PUBLISHED_AT);
      await sync([{ id: 1, locale: 'en' }], [{ id: 9, locale: 'en' }], relationData);

      expect(await linkRows()).toEqual(before);
    });

    it('restores the order columns of a link that already exists instead of inserting it', async () => {
      const relationData = await load(CATEGORY_UID, [{ id: 1, locale: 'en' }], 'published');

      await createVersion(9, 'a', PUBLISHED_AT);
      // relation writes already recreated 9→4 and 4→9, with other orders
      await db.insertInBatches(LINK_TABLE, [
        { category_id: 9, inv_category_id: 4, category_ord: 50 },
        { category_id: 4, inv_category_id: 9, category_ord: 60 },
      ]);

      await sync([{ id: 1, locale: 'en' }], [{ id: 9, locale: 'en' }], relationData);

      const rows = await linkRows();
      expect(rows.filter((row: any) => row.source === 9 || row.target === 9)).toEqual([
        { source: 4, target: 9, order: 4 },
        { source: 9, target: 4, order: 2 },
        { source: 9, target: 9, order: 1 },
      ]);
    });

    it('does nothing when relationData is empty', async () => {
      const transaction = vi.spyOn(db, 'transaction');

      await sync([{ id: 1, locale: 'en' }], [{ id: 9, locale: 'en' }], []);

      expect(transaction).not.toHaveBeenCalled();
    });
  });
});
