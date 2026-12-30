import type { UID } from '@strapi/types';
import createContext from 'unit-test-utils/create-context';
import controller from '../collection-types';

const tagUid: UID.ContentType = 'api::tag.tag';
const articleUid: UID.ContentType = 'api::article.article';

const models = {
  [tagUid]: {
    uid: tagUid,
    kind: 'collectionType',
    options: { draftAndPublish: false },
    attributes: {
      name: { type: 'string' },
      articles: { type: 'relation', relation: 'manyToMany', target: articleUid },
    },
  },
  [articleUid]: {
    uid: articleUid,
    kind: 'collectionType',
    options: { draftAndPublish: true },
    attributes: {
      title: { type: 'string' },
      tags: { type: 'relation', relation: 'manyToMany', target: tagUid },
    },
  },
};

const setupStrapi = () => {
  const findPage = jest.fn().mockResolvedValue({ results: [], pagination: {} });

  const populateBuilder = {
    populateFromQuery: jest.fn().mockReturnThis(),
    populateDeep: jest.fn().mockReturnThis(),
    countRelations: jest.fn().mockReturnThis(),
    withPopulateOverride: jest.fn().mockReturnThis(),
    build: jest.fn().mockResolvedValue({ articles: { count: true } }),
  };

  global.strapi = {
    getModel: jest.fn((uid: UID.ContentType) => models[uid as keyof typeof models]),
    localization: { isLocalizedContentType: jest.fn().mockReturnValue(false) },
    plugins: {
      'content-manager': {
        services: {
          'permission-checker': {
            create: jest.fn().mockReturnValue({
              cannot: { read: jest.fn().mockReturnValue(false) },
              sanitizedQuery: { read: jest.fn(async (query) => query) },
              sanitizeOutput: jest.fn(async (document) => document),
            }),
          },
          'populate-builder': () => populateBuilder,
          'document-manager': { findPage },
          'document-metadata': {
            getManyAvailableStatus: jest.fn().mockResolvedValue([]),
            getStatus: jest.fn().mockReturnValue('published'),
          },
        },
      },
    },
  } as any;

  return { findPage };
};

const createCtx = (model: UID.ContentType) => {
  const ctx = createContext(
    { params: { model }, query: { page: '1', pageSize: '10' } },
    { state: { userAbility: {} } }
  );

  ctx.forbidden = jest.fn();

  return ctx;
};

describe('collection-types find', () => {
  test('loads the draft relations of a content type without Draft & Publish', async () => {
    // The edit view lists the draft versions of related Draft & Publish entries. The list view
    // must count the same entries, including those that have no published version yet.
    const { findPage } = setupStrapi();

    await controller.find(createCtx(tagUid));

    expect(findPage).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' }), tagUid);
  });

  test('keeps the default status of a content type with Draft & Publish', async () => {
    const { findPage } = setupStrapi();

    await controller.find(createCtx(articleUid));

    expect(findPage).toHaveBeenCalledWith(
      expect.not.objectContaining({ status: expect.anything() }),
      articleUid
    );
  });
});
