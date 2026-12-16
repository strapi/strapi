import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errors } from '@strapi/utils';
import type { Core, Data, UID } from '@strapi/types';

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

const uid: UID.ContentType = 'api::article.article';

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

const locales = ['en', 'fr', 'de'];

describe('document service clone', () => {
  const globalWithStrapi = global as unknown as { strapi?: unknown };
  let previousStrapi: unknown;

  beforeEach(() => {
    entryCreate.mockReset();
    previousStrapi = globalWithStrapi.strapi;

    globalWithStrapi.strapi = {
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
            locales.map((locale, index) => {
              const id: Data.ID = index + 1;
              return { id, documentId: 'doc-1', locale, title: `title-${locale}` };
            }),
        }),
      },
    } as unknown as Core.Strapi;
  });

  afterEach(() => {
    globalWithStrapi.strapi = previousStrapi;
  });

  it('creates the locale copies one at a time, in order, each in its own locale', async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    entryCreate.mockImplementation(async (params: { locale: string; data: { locale: string } }) => {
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

    expect(maxInFlight).toBe(1);
    expect(entryCreate.mock.calls.map(([params]) => params.locale)).toEqual(locales);
    expect(entryCreate.mock.calls.map(([params]) => params.data.locale)).toEqual(locales);
    expect(result.entries).toHaveLength(locales.length);
  });

  it('stops at the first failing copy and does not create the remaining locales', async () => {
    entryCreate
      .mockResolvedValueOnce({ id: 100, documentId: 'new-doc', locale: 'en' })
      .mockRejectedValueOnce(new Error('copy failed'));

    const repository = createContentTypeRepository(uid);

    await expect(repository.clone({ documentId: 'doc-1' })).rejects.toThrow('copy failed');
    expect(entryCreate).toHaveBeenCalledTimes(2);
  });

  it('passes each entry locale rather than "*" when cloning with locale: "*"', async () => {
    entryCreate.mockImplementation(
      async (params: { locale: string; data: { locale: string } }) => ({
        id: 100,
        documentId: 'new-doc',
        locale: params.data.locale,
      })
    );

    const repository = createContentTypeRepository(uid);
    const result = await repository.clone({ documentId: 'doc-1', locale: '*' });

    expect(entryCreate.mock.calls.map(([params]) => params.locale)).toEqual(locales);
    expect(result.entries).toHaveLength(locales.length);
  });

  it('clones only the requested locales when given a list of locales', async () => {
    const findMany = vi.fn(async ({ where }: { where: { locale: string[] } }) =>
      locales
        .filter((locale) => where.locale.includes(locale))
        .map((locale, index) => {
          const id: Data.ID = index + 1;
          return { id, documentId: 'doc-1', locale, title: `title-${locale}` };
        })
    );
    const strapi = globalWithStrapi.strapi as unknown as {
      db: { query: () => { findMany: typeof findMany } };
    };
    strapi.db.query = () => ({ findMany });

    entryCreate.mockImplementation(
      async (params: { locale: string; data: { locale: string } }) => ({
        id: 100,
        documentId: 'new-doc',
        locale: params.data.locale,
      })
    );

    const repository = createContentTypeRepository(uid);
    const result = await repository.clone({ documentId: 'doc-1', locale: ['en', 'de'] });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ documentId: 'doc-1', locale: ['en', 'de'] }),
      })
    );
    expect(entryCreate.mock.calls.map(([params]) => params.locale)).toEqual(['en', 'de']);
    expect(result.entries).toHaveLength(2);
  });

  it('names the locale of the copy that failed in the error details', async () => {
    entryCreate
      .mockResolvedValueOnce({ id: 100, documentId: 'new-doc', locale: 'en' })
      .mockRejectedValueOnce(new errors.ValidationError('Invalid value', { errors: [] }));

    const repository = createContentTypeRepository(uid);

    await expect(repository.clone({ documentId: 'doc-1', locale: '*' })).rejects.toMatchObject({
      name: 'ValidationError',
      details: { errors: [], locale: 'fr' },
    });
  });

  it('falls back to queryParams.locale for non-localized content types', async () => {
    const strapi = globalWithStrapi.strapi as unknown as {
      localization: { isLocalizedContentType: () => boolean };
      db: { query: () => { findMany: () => Promise<unknown[]> } };
    };
    strapi.localization.isLocalizedContentType = () => false;
    strapi.db.query = () => ({
      findMany: async () => [{ id: 1, documentId: 'doc-1', locale: null, title: 'title' }],
    });

    entryCreate.mockResolvedValueOnce({ id: 100, documentId: 'new-doc', locale: null });

    const repository = createContentTypeRepository(uid);
    await repository.clone({ documentId: 'doc-1', locale: 'en' });

    expect(entryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        locale: 'en',
      })
    );
  });

  it('returns empty entries without calling entries.create when there are no entries to clone', async () => {
    const strapi = globalWithStrapi.strapi as unknown as {
      db: { query: () => { findMany: () => Promise<unknown[]> } };
    };
    strapi.db.query = () => ({
      findMany: async () => [],
    });

    const repository = createContentTypeRepository(uid);
    const result = await repository.clone({ documentId: 'doc-1' });

    expect(result).toEqual({ documentId: undefined, entries: [] });
    expect(entryCreate).not.toHaveBeenCalled();
  });
});
