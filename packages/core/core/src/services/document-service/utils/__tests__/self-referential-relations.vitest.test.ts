import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UID } from '@strapi/types';

import { load, sync } from '../self-referential-relations';
import { createSqliteDatabase, type SqliteDatabase } from './sqlite-database.test.utils';

const CATEGORY_UID: UID.ContentType = 'api::category.category';
const JOIN_TABLE = 'categories_parent_lnk';
const BATCH_SIZE = 1000;
type RelationData = Parameters<typeof sync>[2];

const createJoinTable = () => ({
  name: JOIN_TABLE,
  joinColumn: { name: 'category_id', referencedColumn: 'id' },
  inverseJoinColumn: { name: 'inv_category_id', referencedColumn: 'id' },
  pivotColumns: ['category_id', 'inv_category_id'],
  orderColumnName: 'category_order',
  inverseOrderColumnName: 'inv_category_order',
});

describe('self-referential-relations', () => {
  let sqlite: SqliteDatabase;

  const setupStrapi = (attributes: Record<string, unknown> = {}) => {
    const db = sqlite.withOverrides({
      metadata: {
        identifiers: { ID_COLUMN: 'id' },
        get: vi.fn().mockReturnValue({ tableName: 'categories', attributes }),
      },
      dialect: { getBatchInsertSize: vi.fn().mockReturnValue(BATCH_SIZE) },
    });

    vi.spyOn(db, 'transaction');

    (global as any).strapi = { db };
  };

  const selectJoinRows = async () =>
    (await sqlite.selectRows(JOIN_TABLE)).map(({ id: _id, ...row }) => row);

  beforeEach(async () => {
    sqlite = await createSqliteDatabase({
      categories: 'document_id varchar(255), locale varchar(255), published_at bigint',
      [JOIN_TABLE]:
        'category_id integer, inv_category_id integer, category_order float, inv_category_order float, field_order float',
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await sqlite.destroy();
  });

  describe('load', () => {
    it('should skip non-relation and non-self-referential attributes', async () => {
      setupStrapi({
        name: { type: 'string' },
        other: {
          type: 'relation',
          target: 'api::other.other',
          joinTable: {
            name: 'other_lnk',
            joinColumn: { name: 'a' },
            inverseJoinColumn: { name: 'b' },
          },
        },
      });

      const result = await load(CATEGORY_UID, [{ id: 10, locale: 'en' }], 'published');

      expect(result).toHaveLength(0);
    });

    it('should skip relations without join table', async () => {
      setupStrapi({ parent: { type: 'relation', target: CATEGORY_UID } });

      const result = await load(CATEGORY_UID, [{ id: 10, locale: 'en' }], 'published');

      expect(result).toHaveLength(0);
    });

    it('should capture relations between the entries and map one-sided ones to their counterparts', async () => {
      // 10 (draft, doc a) → 10, 10 → 11 (draft, doc b), 12 (draft, doc c) → 10
      // 11 and 12 have published counterparts 21 and 22
      await sqlite.insertRows('categories', [
        { id: 10, document_id: 'a', locale: 'en', published_at: null },
        { id: 11, document_id: 'b', locale: 'en', published_at: null },
        { id: 12, document_id: 'c', locale: 'en', published_at: null },
        { id: 21, document_id: 'b', locale: 'en', published_at: 1 },
        { id: 22, document_id: 'c', locale: 'en', published_at: 1 },
      ]);
      await sqlite.insertRows(JOIN_TABLE, [
        { category_id: 10, inv_category_id: 10, category_order: 1 },
        { category_id: 10, inv_category_id: 11, category_order: 2 },
        { category_id: 12, inv_category_id: 10, category_order: 1 },
      ]);
      setupStrapi({
        parent: { type: 'relation', target: CATEGORY_UID, joinTable: createJoinTable() },
      });

      const result = await load(CATEGORY_UID, [{ id: 10, locale: 'en' }], 'published');

      expect(result.map(({ relations, remap }) => ({ relations, remap }))).toEqual([
        {
          relations: [expect.objectContaining({ category_id: 10, inv_category_id: 10 })],
          remap: { source: true, target: true },
        },
        {
          relations: [expect.objectContaining({ category_id: 10, inv_category_id: 21 })],
          remap: { source: true, target: false },
        },
        {
          relations: [expect.objectContaining({ category_id: 22, inv_category_id: 10 })],
          remap: { source: false, target: true },
        },
      ]);
    });
  });

  describe('sync', () => {
    it('should remap and insert self-referential relations with new IDs', async () => {
      setupStrapi();

      const relationData: RelationData = [
        {
          joinTable: createJoinTable(),
          relations: [{ id: 1, category_id: 10, inv_category_id: 10, field_order: 1 }],
        },
      ];

      await sync([{ id: 10, locale: 'en' }], [{ id: 20, locale: 'en' }], relationData);

      expect(await selectJoinRows()).toEqual([
        {
          category_id: 20,
          inv_category_id: 20,
          field_order: 1,
          category_order: null,
          inv_category_order: null,
        },
      ]);
    });

    it('should skip relations where source or target cannot be mapped', async () => {
      setupStrapi();

      const relationData: RelationData = [
        {
          joinTable: createJoinTable(),
          relations: [{ id: 1, category_id: 10, inv_category_id: 99, field_order: 1 }],
        },
      ];

      await sync([{ id: 10, locale: 'en' }], [{ id: 20, locale: 'en' }], relationData);

      expect(await selectJoinRows()).toEqual([]);
    });

    it('should handle multiple locales', async () => {
      setupStrapi();

      const relationData: RelationData = [
        {
          joinTable: createJoinTable(),
          relations: [
            { id: 1, category_id: 10, inv_category_id: 10, field_order: 1 },
            { id: 2, category_id: 11, inv_category_id: 11, field_order: 1 },
          ],
        },
      ];

      await sync(
        [
          { id: 10, locale: 'en' },
          { id: 11, locale: 'fr' },
        ],
        [
          { id: 20, locale: 'en' },
          { id: 21, locale: 'fr' },
        ],
        relationData
      );

      expect(await selectJoinRows()).toEqual([
        expect.objectContaining({ category_id: 20, inv_category_id: 20, field_order: 1 }),
        expect.objectContaining({ category_id: 21, inv_category_id: 21, field_order: 1 }),
      ]);
    });

    it('should restore order columns when a remapped relation already exists', async () => {
      await sqlite.insertRows(JOIN_TABLE, [{ category_id: 20, inv_category_id: 99 }]);
      setupStrapi();

      const relationData: RelationData = [
        {
          joinTable: createJoinTable(),
          relations: [
            {
              id: 1,
              category_id: 10,
              inv_category_id: 99,
              category_order: 2,
              field_order: 5,
            },
          ],
          remap: { source: true, target: false },
        },
      ];

      await sync(
        [
          { id: 10, locale: 'en' },
          { id: 11, locale: 'en' },
        ],
        [{ id: 20, locale: 'en' }],
        relationData
      );

      // only the order column is restored, and no duplicate is inserted
      expect(await selectJoinRows()).toEqual([
        {
          category_id: 20,
          inv_category_id: 99,
          category_order: 2,
          inv_category_order: null,
          field_order: null,
        },
      ]);
    });

    it('should restore order columns when only the target side is remapped', async () => {
      await sqlite.insertRows(JOIN_TABLE, [{ category_id: 99, inv_category_id: 20 }]);
      setupStrapi();

      const relationData: RelationData = [
        {
          joinTable: createJoinTable(),
          relations: [
            {
              id: 1,
              category_id: 99,
              inv_category_id: 10,
              inv_category_order: 2,
              field_order: 5,
            },
          ],
          remap: { source: false, target: true },
        },
      ];

      await sync([{ id: 10, locale: 'en' }], [{ id: 20, locale: 'en' }], relationData);

      expect(await selectJoinRows()).toEqual([
        {
          category_id: 99,
          inv_category_id: 20,
          category_order: null,
          inv_category_order: 2,
          field_order: null,
        },
      ]);
    });

    it('should do nothing when relationData is empty', async () => {
      setupStrapi();

      await sync([{ id: 10, locale: 'en' }], [{ id: 20, locale: 'en' }], []);

      expect(strapi.db.transaction).not.toHaveBeenCalled();
    });
  });
});
