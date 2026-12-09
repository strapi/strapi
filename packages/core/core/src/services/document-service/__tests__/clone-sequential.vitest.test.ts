import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Core, UID } from '@strapi/types';

import { createContentTypeRepository } from '../repository';

const entryCreate = vi.hoisted(() => vi.fn());

vi.mock('../entries', () => ({
  createEntriesService: () => ({
    create: entryCreate,
    update: vi.fn(),
    delete: vi.fn(),
    publish: vi.fn(),
    discardDraft: vi.fn(),
  }),
}));

const uid = 'api::article.article' satisfies UID.ContentType;

const contentType = {
  uid,
  modelType: 'contentType',
  modelName: 'article',
  kind: 'collectionType',
  info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
  attributes: {
    title: { type: 'string' },
  },
};

describe('document service clone', () => {
  const locales = ['en', 'fr', 'de'];

  beforeEach(() => {
    entryCreate.mockReset();

    global.strapi = {
      contentType: () => contentType,
      getModel: () => contentType,
      config: { get: () => undefined },
      get: () => ({ transform: (_uid: UID.ContentType, params: object) => params }),
      localization: { isLocalizedContentType: () => true, getDefaultLocale: async () => 'en' },
      eventHub: { emit: vi.fn() },
      db: {
        transaction: (fn: (ctx: object) => unknown) =>
          fn({ onCommit: () => undefined, onRollback: () => undefined }),
        inTransaction: () => false,
        savepoint: (fn: () => unknown) => fn(),
        query: () => ({
          findMany: async () =>
            locales.map((locale, index) => ({
              id: index + 1,
              documentId: 'doc-1',
              locale,
              title: `title-${locale}`,
            })),
          findOne: async ({ where }: { where: { id: number } }) => ({
            id: where.id,
            documentId: 'new-doc',
          }),
        }),
      },
    } as unknown as Core.Strapi;
  });

  it('creates the locale copies one at a time on the transaction connection', async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    entryCreate.mockImplementation(async (params: { data: { locale: string } }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Yield so overlapping calls would be observed as concurrent
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
      });
      inFlight -= 1;

      return { id: 100, documentId: 'new-doc', locale: params.data.locale };
    });

    const repository = createContentTypeRepository(uid);
    const result = await repository.clone({ documentId: 'doc-1' });

    expect(entryCreate).toHaveBeenCalledTimes(locales.length);
    expect(maxInFlight).toBe(1);
    expect(result.entries).toHaveLength(locales.length);
  });
});
