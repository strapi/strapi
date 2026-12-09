// @ts-expect-error - types are not generated for this file
// eslint-disable-next-line import/no-relative-packages
import createContext from '../../../../../../../tests/helpers/create-context';
import relations from '../relations';

const SHOP_UID = 'api::shop.shop';
const TAG_UID = 'api::tag.tag';

const shopModel = {
  uid: SHOP_UID,
  modelType: 'contentType',
  options: { draftAndPublish: true },
  attributes: {
    tags: { type: 'relation', relation: 'oneToMany', target: TAG_UID },
    mainTag: { type: 'relation', relation: 'oneToOne', target: TAG_UID },
  },
};

// No draft & publish on the target: findExisting then returns the loaded relations as is
const tagModel = {
  uid: TAG_UID,
  modelType: 'contentType',
  options: { draftAndPublish: false },
  attributes: {
    name: { type: 'string' },
  },
};

const PERMITTED_FIELDS = ['name', 'publishedAt', 'updatedAt', 'documentId'];

type Entry = { id?: unknown; [key: string]: unknown };

/**
 * Read rules of a role without conditions: every entry has the fields of the rules.
 */
const unconditionalReadRules = () => ({
  cannotRead: () => false,
  requiresEntity: async () => false,
  sanitizeFields: async (entry: Entry) => entry,
});

/**
 * Read rules of a role that reads the name of the tags it created only.
 */
const creatorReadRules = () => ({
  cannotRead: () => false,
  requiresEntity: async () => true,
  getConditionsQuery: async () => ({ select: ['id'], populate: { createdBy: true } }),
  canRead: (conditionsEntity: Entry) =>
    (conditionsEntity.createdBy as { id: number } | undefined)?.id === 42,
  sanitizeFields: async (entry: Entry) => entry,
});

const setupStrapi = ({
  permissionQuery,
  dbQuery,
  readRules = unconditionalReadRules(),
}: {
  permissionQuery: Record<string, unknown>;
  dbQuery: Record<string, jest.Mock>;
  readRules?: Record<string, unknown>;
}) => {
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
              sanitizedQuery: { read: jest.fn().mockResolvedValue(permissionQuery) },
              sanitizeQuery: jest.fn().mockResolvedValue(permissionQuery),
              readRules,
            }),
          },
          'populate-builder': () => ({
            populateFromQuery: jest.fn().mockReturnThis(),
            build: jest.fn().mockResolvedValue({}),
          }),
          'content-types': {
            findConfiguration: jest.fn().mockResolvedValue({
              metadatas: {
                tags: { edit: { mainField: 'name' } },
                mainTag: { edit: { mainField: 'name' } },
              },
            }),
          },
        },
      },
    },
    plugin: jest.fn(() => ({
      service: (name: string) => global.strapi.plugins['content-manager'].services[name],
    })),
    db: {
      query: jest.fn(() => dbQuery),
    },
    get: jest.fn((name: string) => {
      if (name === 'query-params') {
        // fields -> select, filters -> where, like the real transformer
        return {
          transform: jest.fn((_uid: string, params: any) => ({
            select: params.fields,
            where: params.filters,
          })),
        };
      }
      return undefined;
    }),
  } as any;
};

const createCtx = (targetField: string) =>
  createContext(
    {
      params: { model: SHOP_UID, targetField, id: 'shop-document-id' },
      query: { page: '1', pageSize: '5' },
    },
    { state: { userAbility: {} } }
  );

describe('findExisting', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('when the read permission on the target has no row-level conditions', () => {
    it('loads the page once, with the permitted fields', async () => {
      const dbQuery = {
        findOne: jest.fn().mockResolvedValue({ id: 10 }),
        loadPages: jest.fn().mockResolvedValue({
          results: [{ id: 1, documentId: 'tag-1', name: 'Tag 1' }],
          pagination: { page: 1, pageSize: 5, pageCount: 1, total: 1 },
        }),
        load: jest.fn(),
      };
      // What the permissions manager returns for an unconditional read permission
      setupStrapi({ permissionQuery: { fields: PERMITTED_FIELDS, filters: {} }, dbQuery });

      const ctx = createCtx('tags');
      await relations.findExisting(ctx);

      expect(dbQuery.loadPages).toHaveBeenCalledTimes(1);
      expect(dbQuery.loadPages).toHaveBeenCalledWith(
        { id: 10 },
        'tags',
        expect.objectContaining({
          select: ['id', 'documentId', 'locale', 'publishedAt', 'updatedAt', 'name'],
          ordering: 'desc',
          page: 1,
          pageSize: 5,
        })
      );
      expect(dbQuery.load).not.toHaveBeenCalled();
      expect(ctx.body).toEqual({
        pagination: { page: 1, pageSize: 5, pageCount: 1, total: 1 },
        results: [{ id: 1, documentId: 'tag-1', name: 'Tag 1' }],
      });
    });

    it('does not select fields the user cannot read', async () => {
      const dbQuery = {
        findOne: jest.fn().mockResolvedValue({ id: 10 }),
        loadPages: jest.fn().mockResolvedValue({ results: [], pagination: {} }),
        load: jest.fn(),
      };
      // The permissions manager removed `name` from the fields
      setupStrapi({
        permissionQuery: { fields: ['publishedAt', 'updatedAt', 'documentId'] },
        dbQuery,
      });

      await relations.findExisting(createCtx('tags'));

      expect(dbQuery.loadPages).toHaveBeenCalledTimes(1);
      expect(dbQuery.loadPages.mock.calls[0][2].select).not.toContain('name');
    });

    it('passes no page params to loadPages when the query has none', async () => {
      const dbQuery = {
        findOne: jest.fn().mockResolvedValue({ id: 10 }),
        loadPages: jest.fn().mockResolvedValue({ results: [], pagination: {} }),
        load: jest.fn(),
      };
      setupStrapi({ permissionQuery: { fields: PERMITTED_FIELDS }, dbQuery });

      const ctx = createContext(
        { params: { model: SHOP_UID, targetField: 'tags', id: 'shop-document-id' }, query: {} },
        { state: { userAbility: {} } }
      );
      await relations.findExisting(ctx);

      expect(dbQuery.loadPages).toHaveBeenCalledTimes(1);
      expect(dbQuery.loadPages.mock.calls[0][2].page).toBeUndefined();
      expect(dbQuery.loadPages.mock.calls[0][2].pageSize).toBeUndefined();
    });

    it('loads a to-one relation once and wraps it in a page', async () => {
      const dbQuery = {
        findOne: jest.fn().mockResolvedValue({ id: 10 }),
        loadPages: jest.fn(),
        load: jest.fn().mockResolvedValue({ id: 3, documentId: 'tag-3', name: 'Tag 3' }),
      };
      setupStrapi({ permissionQuery: { fields: PERMITTED_FIELDS }, dbQuery });

      const ctx = createCtx('mainTag');
      await relations.findExisting(ctx);

      expect(dbQuery.load).toHaveBeenCalledTimes(1);
      expect(dbQuery.loadPages).not.toHaveBeenCalled();
      expect(ctx.body).toEqual({
        pagination: { page: 1, pageCount: 1, pageSize: 10, total: 1 },
        results: [{ id: 3, documentId: 'tag-3', name: 'Tag 3' }],
      });
    });
  });

  describe('when the read permission on the target has row-level conditions', () => {
    it('loads the page once, then only keeps the fields of the relations the user can read', async () => {
      const dbQuery = {
        findOne: jest.fn().mockResolvedValue({ id: 10 }),
        loadPages: jest.fn().mockResolvedValue({
          results: [
            { id: 1, documentId: 'tag-1', name: 'Tag 1' },
            { id: 2, documentId: 'tag-2', name: 'Tag 2' },
          ],
          pagination: { page: 1, pageSize: 5, pageCount: 1, total: 2 },
        }),
        load: jest.fn(),
        // The attributes the read conditions use
        findMany: jest.fn().mockResolvedValue([
          { id: 1, createdBy: { id: 42 } },
          { id: 2, createdBy: { id: 7 } },
        ]),
      };
      setupStrapi({
        permissionQuery: { fields: PERMITTED_FIELDS },
        dbQuery,
        readRules: creatorReadRules(),
      });

      const ctx = createCtx('tags');
      await relations.findExisting(ctx);

      expect(dbQuery.loadPages).toHaveBeenCalledTimes(1);
      expect(dbQuery.loadPages).toHaveBeenCalledWith(
        { id: 10 },
        'tags',
        expect.objectContaining({
          select: ['id', 'documentId', 'locale', 'publishedAt', 'updatedAt', 'name'],
          page: 1,
          pageSize: 5,
        })
      );
      expect(dbQuery.findMany).toHaveBeenCalledTimes(1);
      expect(dbQuery.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { $in: [1, 2] } } })
      );
      expect(ctx.body).toEqual({
        pagination: { page: 1, pageSize: 5, pageCount: 1, total: 2 },
        results: [
          { id: 1, documentId: 'tag-1', name: 'Tag 1' },
          { id: 2, documentId: 'tag-2' },
        ],
      });
    });

    it('returns a page without relations as is', async () => {
      const pagination = { page: 3, pageSize: 5, pageCount: 2, total: 7 };
      const dbQuery = {
        findOne: jest.fn().mockResolvedValue({ id: 10 }),
        // A page past the last one
        loadPages: jest.fn().mockResolvedValue({ results: [], pagination }),
        load: jest.fn(),
        findMany: jest.fn(),
      };
      setupStrapi({
        permissionQuery: { fields: PERMITTED_FIELDS },
        dbQuery,
        readRules: creatorReadRules(),
      });

      const ctx = createContext(
        {
          params: { model: SHOP_UID, targetField: 'tags', id: 'shop-document-id' },
          query: { page: '3', pageSize: '5' },
        },
        { state: { userAbility: {} } }
      );
      await relations.findExisting(ctx);

      expect(dbQuery.loadPages).toHaveBeenCalledTimes(1);
      expect(dbQuery.findMany).not.toHaveBeenCalled();
      expect(ctx.body).toEqual({ pagination, results: [] });
    });

    it('returns an empty to-one relation as an empty page', async () => {
      const dbQuery = {
        findOne: jest.fn().mockResolvedValue({ id: 10 }),
        loadPages: jest.fn(),
        load: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(),
      };
      setupStrapi({
        permissionQuery: { fields: PERMITTED_FIELDS },
        dbQuery,
        readRules: creatorReadRules(),
      });

      const ctx = createCtx('mainTag');
      await relations.findExisting(ctx);

      expect(dbQuery.load).toHaveBeenCalledTimes(1);
      expect(ctx.body).toEqual({
        pagination: { page: 1, pageCount: 1, pageSize: 10, total: 0 },
        results: [],
      });
    });
  });
});
