import { omit } from 'lodash';
import { deleteRecords, restoreConfigs } from '../strategies/restore';
import {
  getStrapiFactory,
  getContentTypes,
  setGlobalStrapi,
  getStrapiModels,
} from '../../../../__tests__/test-utils';
import { IConfiguration } from '../../../../types';

const entities = [
  {
    entity: { id: 1, title: 'My first foo' },
    contentType: { uid: 'foo' },
  },
  {
    entity: { id: 4, title: 'Another Foo' },
    contentType: { uid: 'foo' },
  },
  {
    entity: { id: 12, title: 'Last foo' },
    contentType: { uid: 'foo' },
  },
  {
    entity: { id: 1, age: 21 },
    contentType: { uid: 'bar' },
  },
  {
    entity: { id: 2, age: 42 },
    contentType: { uid: 'bar' },
  },
  {
    entity: { id: 7, age: 84 },
    contentType: { uid: 'bar' },
  },
  {
    entity: { id: 9, age: 0 },
    contentType: { uid: 'bar' },
  },
  {
    entity: { id: 10, age: 0 },
    model: { uid: 'model::foo' },
  },
  {
    entity: { id: 11, age: 0 },
    model: { uid: 'model::bar' },
  },
];

afterEach(() => {
  jest.clearAllMocks();
});

const deleteMany = (uid: string) =>
  jest.fn(async () => ({
    count: entities.filter((entity) => {
      if (entity.model) {
        return entity.model.uid === uid;
      }

      return entity.contentType.uid === uid;
    }).length,
  }));

const findMany = (uid: string) => {
  return jest.fn(async () =>
    entities.filter((entity) => {
      if (entity.model) {
        return entity.model.uid === uid;
      }

      return entity.contentType.uid === uid;
    })
  );
};

const create = jest.fn((data) => data);

const getModel = jest.fn((uid: string) => getContentTypes()[uid]);

const query = jest.fn((uid) => {
  return {
    deleteMany: deleteMany(uid),
    findMany: findMany(uid),
    create,
  };
});

const createDtsBoundaryGuards = () => {
  const get = jest.fn(() => {
    throw new Error('Configuration restore must not resolve services');
  });
  const app = jest.fn(() => {
    throw new Error('Configuration restore must not access app directories');
  });
  const dirs = {};

  Object.defineProperty(dirs, 'app', { get: app });

  return { get, app, dirs };
};

describe('Restore ', () => {
  test('Should delete all models and contentTypes', async () => {
    const strapi = getStrapiFactory({
      contentTypes: getContentTypes(),
      query,
      getModel,
      get() {
        return {
          get() {
            return getStrapiModels();
          },
        };
      },
      db: {
        query,
      },
    })();

    setGlobalStrapi(strapi);

    const { count } = await deleteRecords(strapi);
    expect(count).toBe(entities.length);
  });

  test('Should not delete internal models when entities.include lists content types only', async () => {
    const coreStoreDeleteMany = jest.fn(async () => ({ count: 5 }));
    const webhookDeleteMany = jest.fn(async () => ({ count: 2 }));

    const strapi = getStrapiFactory({
      contentTypes: getContentTypes(),
      query: jest.fn((uid: string) => {
        if (uid === 'strapi::core-store') {
          return { deleteMany: coreStoreDeleteMany, findMany: jest.fn(), create };
        }
        if (uid === 'strapi::webhook') {
          return { deleteMany: webhookDeleteMany, findMany: jest.fn(), create };
        }

        return query(uid);
      }),
      getModel,
      get() {
        return {
          get() {
            return [
              { uid: 'strapi::core-store' },
              { uid: 'strapi::webhook' },
              ...getStrapiModels(),
            ];
          },
        };
      },
      db: {
        query: jest.fn((uid: string) => {
          if (uid === 'strapi::core-store') {
            return { deleteMany: coreStoreDeleteMany, findMany: jest.fn(), create };
          }
          if (uid === 'strapi::webhook') {
            return { deleteMany: webhookDeleteMany, findMany: jest.fn(), create };
          }

          return query(uid);
        }),
      },
    })();

    setGlobalStrapi(strapi);

    await deleteRecords(strapi, {
      entities: {
        include: ['foo', 'bar'],
      },
      configuration: {
        coreStore: false,
        webhook: false,
      },
    });

    expect(coreStoreDeleteMany).not.toHaveBeenCalled();
    expect(webhookDeleteMany).not.toHaveBeenCalled();
  });

  test('Should only delete chosen contentType', async () => {
    const strapi = getStrapiFactory({
      contentTypes: getContentTypes(),
      query,
      getModel,
      get() {
        return {
          get() {
            return getStrapiModels();
          },
        };
      },
      db: {
        query,
      },
    })();

    setGlobalStrapi(strapi);

    const { count } = await deleteRecords(strapi, {
      entities: {
        include: ['foo'],
      },
    });
    expect(count).toBe(3);
  });

  test('Should keep included content type filtering when restore filters are empty', async () => {
    const strapi = getStrapiFactory({
      contentTypes: getContentTypes(),
      query,
      getModel,
      get() {
        return {
          get() {
            return getStrapiModels();
          },
        };
      },
      db: {
        query,
      },
    })();

    setGlobalStrapi(strapi);

    const { count } = await deleteRecords(strapi, {
      entities: {
        include: ['foo'],
        filters: [],
      },
    });

    expect(count).toBe(3);
  });

  test('Should only delete chosen model ', async () => {
    const strapi = getStrapiFactory({
      contentTypes: getContentTypes(),
      query,
      getModel,
      get() {
        return {
          get() {
            return getStrapiModels();
          },
        };
      },
      db: {
        query,
      },
    })();

    setGlobalStrapi(strapi);

    const { count } = await deleteRecords(strapi, {
      entities: {
        include: ['model::foo'],
      },
    });

    expect(count).toBe(1);
  });

  test('Should keep excluded content types when restore filters are empty', async () => {
    const strapi = getStrapiFactory({
      contentTypes: getContentTypes(),
      query,
      getModel,
      get() {
        return {
          get() {
            return getStrapiModels();
          },
        };
      },
      db: {
        query,
      },
    })();

    setGlobalStrapi(strapi);

    const { count } = await deleteRecords(strapi, {
      entities: {
        exclude: ['foo'],
        filters: [],
      },
    });

    expect(count).toBe(6);
  });

  test('Should add core store data', async () => {
    const guards = createDtsBoundaryGuards();
    const strapi = getStrapiFactory({
      contentTypes: getContentTypes(),
      get: guards.get,
      dirs: guards.dirs,
      db: {
        query,
      },
    })();
    const config: IConfiguration<{
      key: string;
      type: string;
      environment: null;
      tag: string;
      value: object;
    }> = {
      type: 'core-store',
      value: {
        key: 'test-key',
        type: 'test-type',
        environment: null,
        tag: 'tag',
        value: {},
      },
    };
    const result = await restoreConfigs(strapi, config);

    // The lookup that keeps a key matching a protected row out, then the insert
    expect(strapi.db.query).toBeCalledTimes(2);
    expect(strapi.db.query).toBeCalledWith('strapi::core-store');
    expect(result.data).toMatchObject(config.value);
    expect(guards.get).not.toHaveBeenCalled();
    expect(guards.app).not.toHaveBeenCalled();
  });

  test('Should add webhook data', async () => {
    const guards = createDtsBoundaryGuards();
    const strapi = getStrapiFactory({
      contentTypes: getContentTypes(),
      get: guards.get,
      dirs: guards.dirs,
      db: {
        query,
      },
    })();

    const config: IConfiguration<{
      id: number;
      name: string;
      url: string;
      headers: Record<string, unknown>;
      events: string[];
      enabled: boolean;
    }> = {
      type: 'webhook',
      value: {
        id: 4,
        name: 'christian',
        url: 'https://facebook.com',
        headers: { null: '' },
        events: [
          'entry.create',
          'entry.update',
          'entry.delete',
          'entry.publish',
          'entry.unpublish',
          'media.create',
          'media.update',
          'media.delete',
        ],
        enabled: true,
      },
    };
    const result = await restoreConfigs(strapi, config);
    expect(strapi.db.query).toBeCalledTimes(1);
    expect(strapi.db.query).toBeCalledWith('strapi::webhook');
    expect(result.data).toMatchObject(omit(config.value, ['id']));
    expect(guards.get).not.toHaveBeenCalled();
    expect(guards.app).not.toHaveBeenCalled();
  });
});
