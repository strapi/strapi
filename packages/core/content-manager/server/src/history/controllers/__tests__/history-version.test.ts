import { createHistoryVersionController } from '../history-version';

const CONTENT_TYPE = 'api::article.article';

const setup = (sanitizedQuery: Record<string, unknown>) => {
  const findVersionsPage = jest.fn().mockResolvedValue({
    results: [],
    pagination: { page: 1, pageSize: 20, pageCount: 0, total: 0 },
  });

  const permissionChecker = {
    cannot: { read: jest.fn().mockReturnValue(false) },
    sanitizeQuery: jest.fn().mockResolvedValue(sanitizedQuery),
    sanitizeOutput: jest.fn(async (data: unknown) => data),
  };

  const strapi = {
    getModel: jest.fn().mockReturnValue({ kind: 'collectionType' }),
    plugins: {
      'content-manager': {
        services: {
          'permission-checker': { create: jest.fn().mockReturnValue(permissionChecker) },
        },
      },
    },
  };

  global.strapi = strapi as any;
  // The global unit setup replaces `strapi.service`
  (global.strapi as any).service = jest.fn().mockReturnValue({ findVersionsPage });

  const controller = createHistoryVersionController({ strapi: strapi as any });

  return { controller, findVersionsPage, permissionChecker };
};

const createCtx = (query: Record<string, unknown>) =>
  ({
    query,
    state: { userAbility: {} },
    forbidden: jest.fn(),
  }) as any;

describe('history-version controller findMany', () => {
  it('passes only contentType, documentId, locale, page and pageSize to findVersionsPage', async () => {
    const query = {
      contentType: CONTENT_TYPE,
      documentId: 'doc-1',
      locale: 'en',
      page: '2',
      pageSize: '5',
    };
    // The sanitizer keeps `filters`, `sort`, `populate`, ... because they are valid for the
    // content type. The controller must not forward them to the history version query.
    const { controller, findVersionsPage } = setup({
      ...query,
      filters: { data: { $containsi: 'secret' } },
      sort: 'data:asc',
      populate: ['createdBy'],
      fields: ['data'],
      status: 'draft',
      where: { data: { $containsi: 'secret' } },
    });

    await controller.findMany(createCtx(query));

    expect(findVersionsPage).toHaveBeenCalledTimes(1);
    expect(findVersionsPage).toHaveBeenCalledWith({
      query: {
        contentType: CONTENT_TYPE,
        documentId: 'doc-1',
        locale: 'en',
        page: 2,
        pageSize: 5,
      },
      state: { userAbility: {} },
    });
  });

  it('falls back to the default pagination when page and pageSize are missing', async () => {
    const query = { contentType: CONTENT_TYPE, documentId: 'doc-1' };
    const { controller, findVersionsPage } = setup({ ...query, filters: { id: 1 } });

    await controller.findMany(createCtx(query));

    const [{ query: forwarded }] = findVersionsPage.mock.calls[0];
    expect(forwarded).toEqual({
      contentType: CONTENT_TYPE,
      documentId: 'doc-1',
      locale: undefined,
      page: 1,
      pageSize: 20,
    });
    expect(forwarded).not.toHaveProperty('filters');
  });
});
