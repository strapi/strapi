import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Core, Data, UID } from '@strapi/types';

import { createContentTypeRepository } from '../repository';

const uid = 'api::localized-unique-article.localized-unique-article' satisfies UID.ContentType;

const contentType = {
  uid,
  modelType: 'contentType',
  modelName: 'localized-unique-article',
  kind: 'collectionType',
  options: { draftAndPublish: false },
  pluginOptions: { i18n: { localized: true } },
  info: {
    singularName: 'localized-unique-article',
    pluralName: 'localized-unique-articles',
    displayName: 'LocalizedUniqueArticle',
  },
  attributes: {
    slug: {
      type: 'string',
      unique: true,
      pluginOptions: { i18n: { localized: true } },
    },
  },
};

interface StoredRow {
  id: Data.ID;
  documentId: Data.DocumentID;
  locale: string;
  slug: string;
  publishedAt: Date | null;
}

interface RowWhere {
  id?: Data.ID;
  documentId?: Data.DocumentID;
  slug?: string;
  locale?: string | string[];
  publishedAt?: null | { $null?: boolean; $notNull?: boolean };
}

// Mirrors how the database matches `where` against rows, including array (`IN`) locales.
const matchesWhere = (row: StoredRow, where: RowWhere = {}): boolean => {
  if (where.id !== undefined && row.id !== where.id) {
    return false;
  }
  if (where.documentId !== undefined && row.documentId !== where.documentId) {
    return false;
  }
  if (where.slug !== undefined && row.slug !== where.slug) {
    return false;
  }
  if (Array.isArray(where.locale)) {
    if (!where.locale.includes(row.locale)) {
      return false;
    }
  } else if (where.locale !== undefined && row.locale !== where.locale) {
    return false;
  }
  if (where.publishedAt === null && row.publishedAt !== null) {
    return false;
  }
  if (where.publishedAt && typeof where.publishedAt === 'object') {
    if (where.publishedAt.$null === true && row.publishedAt !== null) {
      return false;
    }
    if (where.publishedAt.$null === false && row.publishedAt === null) {
      return false;
    }
    if (where.publishedAt.$notNull === true && row.publishedAt === null) {
      return false;
    }
  }
  return true;
};

describe('document service clone with several locales and a unique field', () => {
  const globalWithStrapi = global as unknown as { strapi?: unknown };
  let previousStrapi: unknown;
  let rows: StoredRow[];
  let nextId: number;

  beforeEach(() => {
    previousStrapi = globalWithStrapi.strapi;
    const publishedAt = new Date('2026-01-01T00:00:00.000Z');
    rows = [
      { id: 1, documentId: 'doc-1', locale: 'en', slug: 'source-slug', publishedAt },
      { id: 2, documentId: 'doc-1', locale: 'fr', slug: 'source-slug', publishedAt },
    ];
    nextId = 3;

    globalWithStrapi.strapi = {
      contentType: () => contentType,
      getModel: () => contentType,
      config: { get: () => undefined },
      get: () => ({ transform: (_uid: UID.ContentType, params: object) => params }),
      localization: {
        isLocalizedContentType: () => true,
        getDefaultLocale: async () => 'en',
      },
      eventHub: { hasListeners: () => false, emit: vi.fn() },
      db: {
        transaction: (fn: (ctx: object) => unknown) =>
          fn({ onCommit: () => undefined, onRollback: () => undefined }),
        inTransaction: () => true,
        savepoint: (fn: () => unknown) => fn(),
        query: () => ({
          findMany: async ({ where }: { where?: RowWhere } = {}) =>
            rows.filter((row) => matchesWhere(row, where)),
          findOne: async ({ where }: { where?: RowWhere } = {}) =>
            rows.find((row) => matchesWhere(row, where)) ?? null,
          async create({ data }: { data: Omit<StoredRow, 'id'> }) {
            const created: StoredRow = { id: nextId, ...data };
            nextId += 1;
            rows.push(created);
            return created;
          },
        }),
      },
    } as unknown as Core.Strapi;
  });

  afterEach(() => {
    globalWithStrapi.strapi = previousStrapi;
  });

  it('clones every locale when the unique value is new for each locale', async () => {
    const repository = createContentTypeRepository(uid);

    await expect(
      repository.clone({
        documentId: 'doc-1',
        locale: ['en', 'fr'],
        data: { slug: 'cloned-slug' },
      })
    ).resolves.toMatchObject({
      entries: [
        expect.objectContaining({ locale: 'en', slug: 'cloned-slug' }),
        expect.objectContaining({ locale: 'fr', slug: 'cloned-slug' }),
      ],
    });
  });

  it('rejects when another document in one of the target locales already uses the unique value', async () => {
    rows.push({
      id: 99,
      documentId: 'other-doc',
      locale: 'fr',
      slug: 'cloned-slug',
      publishedAt: new Date('2026-01-01T00:00:00.000Z'),
    });

    const repository = createContentTypeRepository(uid);

    await expect(
      repository.clone({
        documentId: 'doc-1',
        locale: ['en', 'fr'],
        data: { slug: 'cloned-slug' },
      })
    ).rejects.toThrow('This attribute must be unique');
  });
});
