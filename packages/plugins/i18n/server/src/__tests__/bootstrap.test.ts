import bootstrap from '../bootstrap';
import { getService } from '../utils';

jest.mock('../audit-logs', () => ({
  registerAuditEvents: jest.fn(),
}));

jest.mock('../utils', () => ({
  getService: jest.fn(),
}));

const getServiceMock = getService as jest.Mock;

const syncNonLocalizedAttributes = jest.fn();
const findOne = jest.fn();

const services: Record<string, unknown> = {
  metrics: { sendDidInitializeEvent: jest.fn() },
  locales: {
    initDefaultLocale: jest.fn(),
    getDefaultLocale: jest.fn(async () => 'en'),
  },
  permissions: {
    sectionsBuilder: { registerLocalesPropertyHandler: jest.fn() },
    actions: {
      registerI18nActions: jest.fn(),
      registerI18nActionsHooks: jest.fn(),
      updateActionsProperties: jest.fn(),
    },
    engine: { registerI18nPermissionsHandlers: jest.fn() },
  },
  'content-types': {
    isLocalizedContentType: () => true,
    getNestedPopulateOfNonLocalizedAttributes: () => ['shared'],
    copyNonLocalizedAttributes(_schema: unknown, data: unknown) {
      if (!data || typeof data !== 'object') {
        return {};
      }
      const { locale: _locale, ...rest } = data as Record<string, unknown>;
      return rest;
    },
  },
  localizations: { syncNonLocalizedAttributes },
  'ai-translations': {
    hasProvider: () => true,
    registerStrapiManagedProvider: jest.fn(),
  },
  'ai-localizations': { setupMiddleware: jest.fn() },
};

const schema = {
  uid: 'api::article.article',
  options: { draftAndPublish: true },
  attributes: {},
};

describe('i18n bootstrap document middleware', () => {
  let middleware: (context: any, next: () => Promise<unknown>) => Promise<unknown>;

  beforeEach(async () => {
    jest.clearAllMocks();
    findOne.mockReset();
    getServiceMock.mockImplementation((name: string) => services[name]);
    findOne.mockResolvedValue({ id: 9, shared: 'value' });

    global.strapi = {
      db: {
        lifecycles: { subscribe: jest.fn() },
        query: jest.fn(() => ({ findOne })),
      },
      documents: {
        use(fn: typeof middleware) {
          middleware = fn;
        },
      },
      has: () => false,
      ai: { admin: { isAvailable: () => false } },
    } as any;

    await bootstrap();
  });

  it('loads the original row for the locale and status being written', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne
      .mockResolvedValueOnce({ id: 9, shared: 'old' })
      .mockResolvedValueOnce({ id: 9, shared: 'new' });

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(findOne).toHaveBeenCalledWith({
      where: {
        documentId: 'doc-1',
        locale: 'fr',
        publishedAt: { $null: true },
      },
      populate: ['shared'],
    });
    expect(findOne).toHaveBeenCalledTimes(2);
    expect(syncNonLocalizedAttributes).toHaveBeenCalled();
  });

  it('compares against the published sibling when the action is publish', async () => {
    const next = jest.fn(async () => ({ id: 9 }));

    await middleware(
      {
        action: 'publish',
        contentType: schema,
        params: { documentId: 'doc-1' },
      },
      next
    );

    expect(findOne).toHaveBeenCalledWith({
      where: {
        documentId: 'doc-1',
        locale: 'en',
        publishedAt: { $ne: null },
      },
      populate: ['shared'],
    });
  });

  it('syncs only the non-localized fields that changed', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    const updated = { rating: 6, blocks: [] };
    findOne.mockResolvedValueOnce({ rating: 5, blocks: [] }).mockResolvedValueOnce(updated);

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(syncNonLocalizedAttributes).toHaveBeenCalledWith(updated, schema, ['rating']);
  });

  it('does not sync when no non-localized field changed', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne
      .mockResolvedValueOnce({ rating: 5, blocks: [] })
      .mockResolvedValueOnce({ rating: 5, blocks: [] });

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(syncNonLocalizedAttributes).not.toHaveBeenCalled();
  });

  it('syncs every non-localized field when there is no original row', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    const created = { rating: 5, blocks: [] };
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(created);

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(syncNonLocalizedAttributes).toHaveBeenCalledWith(created, schema, ['rating', 'blocks']);
  });

  it('compares the default locale sibling when the locale being written does not exist yet', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ shared: 'same' })
      .mockResolvedValueOnce({ shared: 'same' });

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(findOne).toHaveBeenNthCalledWith(1, {
      where: {
        documentId: 'doc-1',
        locale: 'fr',
        publishedAt: { $null: true },
      },
      populate: ['shared'],
    });
    expect(findOne).toHaveBeenNthCalledWith(2, {
      where: {
        documentId: 'doc-1',
        locale: 'en',
        publishedAt: { $null: true },
      },
      populate: ['shared'],
    });
    expect(findOne).toHaveBeenCalledTimes(3);
    expect(syncNonLocalizedAttributes).not.toHaveBeenCalled();
  });

  it('compares any other locale when the default locale has no row either', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ shared: 'same' })
      .mockResolvedValueOnce({ shared: 'same' });

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(findOne).toHaveBeenNthCalledWith(3, {
      where: {
        documentId: 'doc-1',
        locale: { $ne: 'fr' },
        publishedAt: { $null: true },
      },
      populate: ['shared'],
    });
    expect(syncNonLocalizedAttributes).not.toHaveBeenCalled();
  });

  it('compares a sibling when a write without a locale creates the default locale row', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ shared: 'same' })
      .mockResolvedValueOnce({ shared: 'same' });

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { documentId: 'doc-1' },
      },
      next
    );

    expect(findOne).toHaveBeenNthCalledWith(2, {
      where: {
        documentId: 'doc-1',
        locale: { $ne: 'en' },
        publishedAt: { $null: true },
      },
      populate: ['shared'],
    });
    expect(syncNonLocalizedAttributes).not.toHaveBeenCalled();
  });

  it('does not look up a sibling for a wildcard locale', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ shared: 'new' });

    await middleware(
      {
        action: 'publish',
        contentType: schema,
        params: { locale: '*', documentId: 'doc-1' },
      },
      next
    );

    expect(findOne).toHaveBeenCalledTimes(2);
    expect(findOne).toHaveBeenNthCalledWith(1, {
      where: { documentId: 'doc-1', locale: 'en', publishedAt: { $ne: null } },
      populate: ['shared'],
    });
    expect(findOne).toHaveBeenNthCalledWith(2, { where: { id: 9 }, populate: ['shared'] });
    expect(syncNonLocalizedAttributes).toHaveBeenCalled();
  });

  it('syncs when the locale has no row and no other locale exists', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ shared: 'new' });

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(findOne).toHaveBeenCalledTimes(4);
    expect(syncNonLocalizedAttributes).toHaveBeenCalled();
  });

  it('syncs the draft, then the published change, when update publishes in the same call', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    const publishedAt = '2026-01-01T00:00:00.000Z';
    const publishedRow = { documentId: 'doc-1', locale: 'fr', publishedAt, shared: 'new' };
    const draftRow = { documentId: 'doc-1', locale: 'fr', publishedAt: null, shared: 'new' };
    findOne
      .mockResolvedValueOnce({ documentId: 'doc-1', locale: 'fr', publishedAt, shared: 'old' })
      .mockResolvedValueOnce({
        documentId: 'doc-1',
        locale: 'fr',
        publishedAt: null,
        shared: 'old',
      })
      .mockResolvedValueOnce(publishedRow)
      .mockResolvedValueOnce(draftRow);

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1', status: 'published' },
      },
      next
    );

    expect(findOne).toHaveBeenNthCalledWith(1, {
      where: { documentId: 'doc-1', locale: 'fr', publishedAt: { $ne: null } },
      populate: ['shared'],
    });
    expect(findOne).toHaveBeenNthCalledWith(2, {
      where: { documentId: 'doc-1', locale: 'fr', publishedAt: { $null: true } },
      populate: ['shared'],
    });
    expect(findOne).toHaveBeenNthCalledWith(4, {
      where: { documentId: 'doc-1', locale: 'fr', publishedAt: null },
      populate: ['shared'],
    });
    expect(syncNonLocalizedAttributes).toHaveBeenCalledTimes(2);
    expect(syncNonLocalizedAttributes).toHaveBeenNthCalledWith(1, draftRow, schema, ['shared']);
    expect(syncNonLocalizedAttributes).toHaveBeenNthCalledWith(2, publishedRow, schema, ['shared']);
  });

  it('syncs only the draft when update publishes a new locale that inherits the published values', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    const publishedRow = { documentId: 'doc-1', locale: 'fr', shared: 'live' };
    const draftRow = { documentId: 'doc-1', locale: 'fr', shared: 'new' };
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ documentId: 'doc-1', locale: 'en', shared: 'live' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ documentId: 'doc-1', locale: 'en', shared: 'live' })
      .mockResolvedValueOnce(publishedRow)
      .mockResolvedValueOnce(draftRow);

    await middleware(
      {
        action: 'update',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1', status: 'published' },
      },
      next
    );

    expect(syncNonLocalizedAttributes).toHaveBeenCalledTimes(1);
    expect(syncNonLocalizedAttributes).toHaveBeenCalledWith(draftRow, schema, ['shared']);
  });

  it('compares only the written row when update publishes a type without draft and publish', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne
      .mockResolvedValueOnce({ documentId: 'doc-1', locale: 'fr', shared: 'old' })
      .mockResolvedValueOnce({ documentId: 'doc-1', locale: 'fr', shared: 'new' });

    await middleware(
      {
        action: 'update',
        contentType: { ...schema, options: { draftAndPublish: false } },
        params: { locale: 'fr', documentId: 'doc-1', status: 'published' },
      },
      next
    );

    expect(findOne).toHaveBeenCalledTimes(2);
    expect(syncNonLocalizedAttributes).toHaveBeenCalledTimes(1);
  });

  it('syncs when a first publish differs from the published sibling', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ shared: 'live' })
      .mockResolvedValueOnce({ shared: 'changed' });

    await middleware(
      {
        action: 'publish',
        contentType: schema,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(findOne).toHaveBeenNthCalledWith(2, {
      where: {
        documentId: 'doc-1',
        locale: 'en',
        publishedAt: { $ne: null },
      },
      populate: ['shared'],
    });
    expect(syncNonLocalizedAttributes).toHaveBeenCalledWith({ shared: 'changed' }, schema, [
      'shared',
    ]);
  });

  it('does not sync when a new locale keeps the same locale-matched relation in a shared component', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    const compoSchema = {
      attributes: {
        tag: { type: 'relation', relation: 'oneToOne', target: 'api::tag.tag' },
      },
    };
    const articleWithCompo = {
      uid: 'api::article.article',
      options: { draftAndPublish: true },
      attributes: {
        shared: { type: 'component', component: 'default.compo', repeatable: false },
      },
    };

    (global.strapi as any).getModel = jest.fn((uid: string) =>
      uid === 'default.compo' ? compoSchema : undefined
    );

    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        locale: 'en',
        shared: { tag: { id: 1, documentId: 'tag-1', locale: 'en' } },
      })
      .mockResolvedValueOnce({
        locale: 'fr',
        shared: { tag: { id: 2, documentId: 'tag-1', locale: 'fr' } },
      });

    await middleware(
      {
        action: 'update',
        contentType: articleWithCompo,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(syncNonLocalizedAttributes).not.toHaveBeenCalled();
  });

  it('syncs when a new locale changes a relation target document or locale in a shared component', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    const compoSchema = {
      attributes: {
        tag: { type: 'relation', relation: 'oneToOne', target: 'api::tag.tag' },
      },
    };
    const articleWithCompo = {
      uid: 'api::article.article',
      options: { draftAndPublish: true },
      attributes: {
        shared: { type: 'component', component: 'default.compo', repeatable: false },
      },
    };

    (global.strapi as any).getModel = jest.fn((uid: string) =>
      uid === 'default.compo' ? compoSchema : undefined
    );

    const changedDoc = {
      locale: 'fr',
      shared: { tag: { id: 3, documentId: 'tag-2', locale: 'fr' } },
    };
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        locale: 'en',
        shared: { tag: { id: 1, documentId: 'tag-1', locale: 'en' } },
      })
      .mockResolvedValueOnce(changedDoc);

    await middleware(
      {
        action: 'update',
        contentType: articleWithCompo,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(syncNonLocalizedAttributes).toHaveBeenCalledWith(changedDoc, articleWithCompo, [
      'shared',
    ]);

    syncNonLocalizedAttributes.mockClear();

    const mismatchedLocale = {
      locale: 'fr',
      shared: { tag: { id: 1, documentId: 'tag-1', locale: 'en' } },
    };
    findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        locale: 'en',
        shared: { tag: { id: 1, documentId: 'tag-1', locale: 'en' } },
      })
      .mockResolvedValueOnce(mismatchedLocale);

    await middleware(
      {
        action: 'update',
        contentType: articleWithCompo,
        params: { locale: 'fr', documentId: 'doc-1' },
      },
      next
    );

    expect(syncNonLocalizedAttributes).toHaveBeenCalledWith(mismatchedLocale, articleWithCompo, [
      'shared',
    ]);
  });

  it('skips the original lookup when the document id is missing', async () => {
    const next = jest.fn(async () => ({ id: 9 }));
    findOne.mockClear();

    await middleware(
      {
        action: 'create',
        contentType: schema,
        params: { locale: 'fr', documentId: 12 },
      },
      next
    );

    expect(findOne).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledWith({
      where: { id: 9 },
      populate: ['shared'],
    });
  });
});
