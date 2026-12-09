// @ts-expect-error - types are not generated for this file
// eslint-disable-next-line import/no-relative-packages
import createContext from '../../../../../../../tests/helpers/create-context';
import relations from '../relations';

/**
 * Read rules of a role without conditions: every entry has the fields of the rules.
 */
const createReadRules = () => ({
  cannotRead: () => false,
  requiresEntity: async () => false,
  sanitizeFields: async (entry: object) => entry,
  sanitizeSort: async (sort: unknown) => sort,
});

const SHOP_UID = 'api::shop.shop';
const TAG_UID = 'api::tag.tag';

const shopModel = {
  uid: SHOP_UID,
  modelType: 'contentType',
  options: { draftAndPublish: true },
  attributes: {
    tags: { type: 'relation', target: TAG_UID },
  },
};

const tagModel = {
  uid: TAG_UID,
  modelType: 'contentType',
  options: { draftAndPublish: false },
  attributes: {
    name: { type: 'string' },
  },
};

const createQueryBuilder = () => {
  const qb: Record<string, any> = {};
  qb.getAlias = jest.fn(() => 't1');
  qb.where = jest.fn(() => qb);
  qb.join = jest.fn(() => qb);
  qb.select = jest.fn(() => qb);
  qb.getKnexQuery = jest.fn(() => 'SUBQUERY');
  return qb;
};

const setupStrapi = (queryBuilder: ReturnType<typeof createQueryBuilder>) => {
  global.strapi = {
    getModel: jest.fn((uid: string) => {
      if (uid === SHOP_UID) {
        return shopModel;
      }
      if (uid === TAG_UID) {
        return tagModel;
      }
      return null;
    }),
    localization: {
      isLocalizedContentType: jest.fn(() => false),
    },
    plugins: {
      'content-manager': {
        services: {
          'permission-checker': {
            create: jest.fn().mockReturnValue({
              can: { read: jest.fn().mockReturnValue(true) },
              cannot: { read: jest.fn().mockReturnValue(false) },
              readRules: createReadRules(),
              sanitizeQuery: jest.fn(async (query: object) => query),
              sanitizedQuery: { read: jest.fn().mockResolvedValue({}) },
            }),
          },
          'populate-builder': () => ({
            populateFromQuery: jest.fn().mockReturnThis(),
            build: jest.fn().mockResolvedValue({}),
          }),
          'content-types': {
            findConfiguration: jest.fn().mockResolvedValue({
              metadatas: {
                tags: {
                  edit: {
                    mainField: 'name',
                  },
                },
              },
            }),
          },
        },
      },
    },
    db: {
      query: jest.fn().mockReturnValue({
        findOne: jest.fn().mockResolvedValue({ id: 10 }),
        findPage: jest.fn().mockResolvedValue({ results: [], pagination: {} }),
      }),
      queryBuilder: jest.fn(() => queryBuilder),
    },
    get: jest.fn((name: string) => {
      if (name === 'query-params') {
        return { transform: jest.fn((_uid: string, params: unknown) => params) };
      }
      return undefined;
    }),
  } as any;
};

const createCtx = (query: Record<string, unknown>) => {
  return createContext(
    {
      params: { model: SHOP_UID, targetField: 'tags' },
      query,
    },
    { state: { userAbility: {} } }
  );
};

describe('findAvailable source-row status filter', () => {
  let queryBuilder: ReturnType<typeof createQueryBuilder>;

  beforeEach(() => {
    queryBuilder = createQueryBuilder();
    setupStrapi(queryBuilder);
  });

  test('draft exclusion only matches the draft source row (issue #23743)', async () => {
    await relations.findAvailable(createCtx({ id: 'shop-doc', status: 'draft' }));

    expect(queryBuilder.where).toHaveBeenCalledWith(
      expect.objectContaining({
        document_id: 'shop-doc',
        published_at: { $null: true },
      })
    );
    expect(queryBuilder.where.mock.calls[0][0]['t1.published_at']).toBeUndefined();
  });

  test('published exclusion only matches the published source row', async () => {
    await relations.findAvailable(createCtx({ id: 'shop-doc', status: 'published' }));

    expect(queryBuilder.where).toHaveBeenCalledWith(
      expect.objectContaining({
        document_id: 'shop-doc',
        published_at: { $notNull: true },
      })
    );
  });
});

describe('findAvailable search and omitted ids', () => {
  beforeEach(() => {
    setupStrapi(createQueryBuilder());
  });

  const getFindPageParams = () => {
    const { findPage } = (global.strapi.db.query as jest.Mock).mock.results[0].value;
    return findPage.mock.calls[0][0];
  };

  test('searches the main field with the given where operator', async () => {
    await relations.findAvailable(createCtx({ _q: 'foo', _filter: '$eq' }));

    expect(getFindPageParams().filters.$and).toContainEqual({ name: { $eq: 'foo' } });
  });

  test('searches the main field with $containsi when the operator is not a string', async () => {
    await relations.findAvailable(createCtx({ _q: 'foo', _filter: ['$eq'] }));

    expect(getFindPageParams().filters.$and).toContainEqual({ name: { $containsi: 'foo' } });
  });

  test('searches the main field with $containsi when the operator is unknown', async () => {
    await relations.findAvailable(createCtx({ _q: 'foo', _filter: '$unknown' }));

    expect(getFindPageParams().filters.$and).toContainEqual({ name: { $containsi: 'foo' } });
  });

  test('does not filter out ids when idsToOmit is absent', async () => {
    await relations.findAvailable(createCtx({}));

    expect(getFindPageParams().filters.$and).not.toContainEqual(
      expect.objectContaining({ id: expect.anything() })
    );
  });

  test('does not filter out ids when idsToOmit is empty', async () => {
    await relations.findAvailable(createCtx({ idsToOmit: [] }));

    expect(getFindPageParams().filters.$and).not.toContainEqual(
      expect.objectContaining({ id: expect.anything() })
    );
  });

  test('filters out the unique omitted ids', async () => {
    await relations.findAvailable(createCtx({ idsToOmit: ['3', '3', '4'] }));

    expect(getFindPageParams().filters.$and).toContainEqual({ id: { $notIn: ['3', '4'] } });
  });
});

describe('findAvailable client sort and filters', () => {
  /**
   * Sets up a permission checker whose sanitized read query is the query it is given, with read
   * rules that have conditions or not.
   */
  const setupPermissionChecker = ({ conditions }: { conditions: boolean }) => {
    setupStrapi(createQueryBuilder());

    const readRules = {
      ...createReadRules(),
      requiresEntity: async () => conditions,
      getConditionsQuery: async () => ({ select: ['id'], populate: {} }),
      canRead: () => true,
    };
    const read = jest.fn(async (query: object) => query);
    const { create } = global.strapi.plugins['content-manager'].services['permission-checker'];

    create.mockReturnValue({ ...create(), readRules, sanitizedQuery: { read } });

    return { read };
  };

  const getFindPageParams = () => {
    const { findPage } = (global.strapi.db.query as jest.Mock).mock.results[0].value;
    return findPage.mock.calls[0][0];
  };

  const clientQuery = { sort: 'secret:asc', filters: { secret: { $eq: 'a' } } };

  test('ignores the client sort and filters when the read rules have conditions', async () => {
    const { read } = setupPermissionChecker({ conditions: true });

    await relations.findAvailable(createCtx({ ...clientQuery }));

    expect(read).toHaveBeenCalledWith({});
    // The entries are sorted on the main field the rules without conditions grant
    expect(getFindPageParams().sort).toBe('name');
    expect(getFindPageParams().filters.$and).not.toContainEqual(clientQuery.filters);
  });

  test('keeps the client sort and filters when the read rules have no conditions', async () => {
    const { read } = setupPermissionChecker({ conditions: false });

    await relations.findAvailable(createCtx({ ...clientQuery }));

    expect(read).toHaveBeenCalledWith(clientQuery);
    expect(getFindPageParams().sort).toBe('secret:asc');
  });
});
