import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Core, UID } from '@strapi/types';

import { CATEGORY_UID, PRODUCT_UID, SHOP_UID, models } from './utils';
import { transformParamsDocumentId } from '../id-transform';
import { transformData } from '../data';

interface Row {
  id: number;
  documentId: string;
  locale: string;
  publishedAt: Date | null;
}

const published = new Date();

const rows: Record<string, Row[]> = {
  [CATEGORY_UID]: [
    { id: 1, documentId: 'category-1', locale: 'en', publishedAt: null },
    { id: 2, documentId: 'category-1', locale: 'en', publishedAt: published },
    { id: 3, documentId: 'category-1', locale: 'fr', publishedAt: null },
    { id: 4, documentId: 'category-1', locale: 'fr', publishedAt: published },
    { id: 5, documentId: 'category-2', locale: 'en', publishedAt: null },
    { id: 6, documentId: 'category-2', locale: 'en', publishedAt: published },
    { id: 7, documentId: 'category-3', locale: 'en', publishedAt: null },
    { id: 8, documentId: 'category-4', locale: 'en', publishedAt: published },
  ],
  [PRODUCT_UID]: [
    { id: 11, documentId: 'product-1', locale: 'en', publishedAt: null },
    { id: 12, documentId: 'product-1', locale: 'en', publishedAt: published },
  ],
};

const matchesStatus = (row: Row, publishedAt: unknown) => {
  if (publishedAt === undefined) return true;
  if (publishedAt === null) return row.publishedAt === null;
  return row.publishedAt !== null;
};

const findMany = vi.fn((uid: string, { where }: any) => {
  return (rows[uid] ?? []).filter((row) => {
    if (where.id) {
      return where.id.$in.map(String).includes(String(row.id));
    }

    return (
      where.documentId.$in.includes(row.documentId) &&
      (where.locale === undefined || where.locale === row.locale) &&
      matchesStatus(row, where.publishedAt)
    );
  });
});

const entryLookups = (uid: UID.Schema) => {
  return findMany.mock.calls.filter(([queryUid, { where }]) => queryUid === uid && where.id);
};

describe('Transform relational data | Entries given by id', () => {
  global.strapi = {
    getModel: (uid: string) => models[uid],
    localization: {
      isLocalizedContentType: () => true,
      getDefaultLocale: async () => 'en',
    },
    db: {
      query: vi.fn((uid: string) => ({ findMany: (params: any) => findMany(uid, params) })),
    },
  } as unknown as Core.Strapi;

  beforeEach(() => {
    findMany.mockClear();
  });

  describe('Draft source', () => {
    it('links the draft entry of a published entry id', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: { categories: [2, '6'], category: 2 },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({
        categories: { set: [{ id: 1 }, { id: 5 }] },
        category: { set: [{ id: 1 }] },
      });
    });

    it('keeps a draft entry id', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: { categories: [{ id: 1 }, { id: 5 }] },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({ categories: { set: [{ id: 1 }, { id: 5 }] } });
    });

    it('maps connect, disconnect and set', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: {
          categories: { connect: [{ id: 2 }], disconnect: [6] },
          relatedProducts: { set: [{ id: 12 }] },
        },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({
        categories: { connect: [{ id: 1 }], disconnect: [{ id: 5 }, { id: 6 }] },
        relatedProducts: { set: [{ id: 11 }] },
      });
    });

    it('disconnects the given entry too', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: { categories: { disconnect: [2, { id: 5 }, 8, 999] }, category: { disconnect: [2] } },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({
        categories: { disconnect: [{ id: 1 }, { id: 2 }, { id: 5 }, { id: 8 }, { id: 999 }] },
        category: { disconnect: [{ id: 1 }, { id: 2 }] },
      });
    });

    it('maps positional arguments given by id', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: {
          categories: {
            connect: [
              { id: 2, position: { before: 6 } },
              { id: 6, position: { after: 2 } },
            ],
          },
        },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({
        categories: {
          connect: [
            { id: 1, position: { before: 5 } },
            { id: 5, position: { after: 1 } },
          ],
        },
      });
    });

    it('keeps the locale of the given entry', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: { categories: [4] },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({ categories: { set: [{ id: 3 }] } });
    });

    it('keeps the extra keys of the given relation', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: { categories: [{ id: 2, locale: 'en' }] },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({ categories: { set: [{ id: 1, locale: 'en' }] } });
    });

    it('mixes entries given by id and by documentId', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: { categories: ['category-2', 2] },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({ categories: { set: [{ id: 5 }, { id: 1 }] } });
    });

    it('keeps an unknown id', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: { categories: [999, 2] },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({ categories: { set: [{ id: 999 }, { id: 1 }] } });
    });

    it('throws when the document has no draft entry', async () => {
      await expect(
        transformParamsDocumentId(PRODUCT_UID, {
          data: { categories: [8] },
          locale: 'en',
          status: 'draft',
        })
      ).rejects.toThrow('Document with id "category-4", locale "en" not found');
    });

    it('loads the entries of a target in one query', async () => {
      await transformParamsDocumentId(PRODUCT_UID, {
        data: {
          categories: { connect: [2, 6], disconnect: [{ id: 4 }] },
          category: { id: 2 },
          relatedProducts: [12],
        },
        locale: 'en',
        status: 'draft',
      });

      expect(entryLookups(CATEGORY_UID)).toHaveLength(1);
      expect(entryLookups(PRODUCT_UID)).toHaveLength(1);
    });
  });

  describe('Published source', () => {
    it('links the published entry of a draft entry id', async () => {
      const { data } = await transformParamsDocumentId(PRODUCT_UID, {
        data: { categories: [1, 6], category: 1 },
        locale: 'en',
        status: 'published',
      });

      expect(data).toEqual({
        categories: { set: [{ id: 2 }, { id: 6 }] },
        category: { set: [{ id: 2 }] },
      });
    });

    it('drops a document without a published entry when missing ids are allowed', async () => {
      const data = await transformData(
        { categories: [7, 1] },
        { uid: PRODUCT_UID, locale: 'en', status: 'published', allowMissingId: true }
      );

      expect(data).toEqual({ categories: { set: [{ id: 2 }] } });
    });
  });

  describe('Source without draft and publish', () => {
    it('keeps the given entry', async () => {
      const { data } = await transformParamsDocumentId(SHOP_UID, {
        data: { products: [12], product: { id: 11 } },
        locale: 'en',
        status: 'draft',
      });

      expect(data).toEqual({
        products: { set: [{ id: 12 }] },
        product: { set: [{ id: 11 }] },
      });
      expect(entryLookups(PRODUCT_UID)).toHaveLength(0);
    });
  });
});
