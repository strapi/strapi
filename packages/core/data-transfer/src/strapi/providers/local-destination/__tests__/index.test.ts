import { mkdtemp, mkdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { createLocalStrapiDestinationProvider } from '../index';
import * as restoreApi from '../strategies/restore';
import {
  assertWriteStreamBackpressure,
  createSlowWritable,
  getStrapiFactory,
  getContentTypes,
  setGlobalStrapi,
  getStrapiModels,
} from '../../../../__tests__/test-utils';
import type { IEntity } from '../../../../types';

afterEach(() => {
  jest.clearAllMocks();
});

jest.mock('../strategies/restore', () => {
  return {
    __esModule: true,
    ...jest.requireActual('../strategies/restore'),
  };
});

const strapiCommonProperties = {
  config: {
    get(service) {
      if (service === 'plugin::upload') {
        return { provider: 'local' };
      }
    },
  },
  dirs: {
    static: {
      public: '/assets/',
    },
  },
};

const transaction = jest.fn(async (cb) => {
  const trx = {};
  const rollback = jest.fn();
  // eslint-disable-next-line node/no-callback-literal
  await cb({ trx, rollback });
});

describe('Local Strapi Source Destination', () => {
  describe('Bootstrap', () => {
    test('Should not have a defined Strapi instance if bootstrap has not been called', () => {
      const provider = createLocalStrapiDestinationProvider({
        getStrapi: getStrapiFactory({
          db: {
            transaction,
            lifecycles: {
              enable: jest.fn(),
              disable: jest.fn(),
            },
          },
          ...strapiCommonProperties,
        }),
        strategy: 'restore',
        restore: {
          entities: {
            exclude: [],
          },
        },
      });

      expect(provider.strapi).not.toBeDefined();
    });

    test('Should have a defined Strapi instance if bootstrap has been called', async () => {
      const provider = createLocalStrapiDestinationProvider({
        getStrapi: getStrapiFactory({
          db: {
            transaction,
            lifecycles: {
              enable: jest.fn(),
              disable: jest.fn(),
            },
          },
          ...strapiCommonProperties,
        }),
        strategy: 'restore',
        restore: {
          entities: {
            exclude: [],
          },
        },
      });
      await provider.bootstrap();

      expect(provider.strapi).toBeDefined();
    });
  });

  describe('Strategy', () => {
    test('requires strategy to be restore', async () => {
      const restoreProvider = createLocalStrapiDestinationProvider({
        getStrapi: getStrapiFactory({
          db: {
            transaction,
            lifecycles: {
              enable: jest.fn(),
              disable: jest.fn(),
            },
          },
          ...strapiCommonProperties,
        }),
        strategy: 'restore',
        restore: {
          entities: {
            exclude: [],
          },
        },
      });
      await restoreProvider.bootstrap();
      expect(restoreProvider.strapi).toBeDefined();

      await expect(
        (async () => {
          const invalidProvider = createLocalStrapiDestinationProvider({
            getStrapi: getStrapiFactory({
              db: {
                transaction,
                lifecycles: {
                  enable: jest.fn(),
                  disable: jest.fn(),
                },
              },
            }),
            // @ts-expect-error -- Invalid strategy exercises provider validation.
            strategy: 'foo',
          });
          await invalidProvider.bootstrap();
        })()
      ).rejects.toThrow();
    });

    test('Should not delete entities that are not included', async () => {
      const query = jest.fn((uid) => ({
        deleteMany: jest.fn(async () => ({ count: uid === 'foo' ? 3 : 0 })),
        findMany: jest.fn(async () => []),
      }));

      const getModel = jest.fn((uid: string) => getContentTypes()[uid]);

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
          transaction,
          queryBuilder: jest.fn().mockReturnValue({
            select: jest.fn().mockReturnThis(),
            orderBy: jest.fn().mockReturnThis(),
            stream: jest.fn().mockReturnValue([]),
            transacting: jest.fn().mockReturnThis(),
          }),
          lifecycles: {
            enable: jest.fn(),
            disable: jest.fn(),
          },
        },
        ...strapiCommonProperties,
      })();

      setGlobalStrapi(strapi);

      const provider = createLocalStrapiDestinationProvider({
        getStrapi: () => strapi,
        strategy: 'restore',
        restore: {
          entities: {
            include: ['foo'],
            exclude: [],
          },
          assets: false,
          configuration: {
            coreStore: false,
            webhook: false,
          },
        },
      });
      const deleteAllSpy = jest.spyOn(restoreApi, 'deleteRecords');
      const diagnostics = { report: jest.fn() };

      await provider.bootstrap(diagnostics as any);
      await provider.beforeTransfer();

      expect(deleteAllSpy).toHaveBeenCalledTimes(1);
      expect(deleteAllSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          entities: expect.objectContaining({
            include: ['foo'],
          }),
        })
      );
      expect(diagnostics.report).not.toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'info',
          details: expect.objectContaining({ message: 'deleting all assets' }),
        })
      );
    });

    test('Should delete all entities if it is a restore with only exclude property', async () => {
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

      const query = jest.fn((uid) => {
        return {
          deleteMany: deleteMany(uid),
          findMany: findMany(uid),
        };
      });

      const getModel = jest.fn((uid: string) => getContentTypes()[uid]);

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
          transaction,
          queryBuilder: jest.fn().mockReturnValue({
            select: jest.fn().mockReturnThis(),
            orderBy: jest.fn().mockReturnThis(),
            stream: jest.fn().mockReturnValue([]),
            transacting: jest.fn().mockReturnThis(),
          }),
          lifecycles: {
            enable: jest.fn(),
            disable: jest.fn(),
          },
        },
        ...strapiCommonProperties,
      })();

      setGlobalStrapi(strapi);

      const provider = createLocalStrapiDestinationProvider({
        getStrapi: () => strapi,
        strategy: 'restore',
        restore: {
          entities: {
            exclude: [],
          },
        },
      });
      const deleteAllSpy = jest.spyOn(restoreApi, 'deleteRecords');
      await provider.bootstrap();
      await provider.beforeTransfer();

      expect(deleteAllSpy).toBeCalledTimes(1);
    });
    test('Should order asset cleanup stream by id when restoring assets', async () => {
      const publicDir = await mkdtemp(join(tmpdir(), 'strapi-dest-assets-'));
      await mkdir(join(publicDir, 'uploads'), { recursive: true });

      try {
        const orderBy = jest.fn().mockReturnThis();
        const deleteAsset = jest.fn();
        const assetRow = { id: 1, hash: 'test-hash', ext: '.jpg', url: '/uploads/test.jpg' };

        const deleteMany = jest.fn(() => jest.fn().mockResolvedValue({ count: 0 }));
        const query = jest.fn((uid) => ({
          deleteMany: deleteMany(uid),
          findMany: jest.fn(async () => []),
        }));

        const strapi = getStrapiFactory({
          contentTypes: getContentTypes(),
          query,
          getModel: jest.fn((uid: string) => getContentTypes()[uid]),
          get() {
            return {
              get() {
                return getStrapiModels();
              },
            };
          },
          plugins: {
            upload: {
              provider: {
                delete: deleteAsset,
              },
            },
          },
          plugin: jest.fn(() => ({
            provider: {
              delete: deleteAsset,
            },
          })),
          plugin: jest.fn(() => ({
            provider: {
              delete: deleteAsset,
            },
          })),
          db: {
            query,
            transaction,
            queryBuilder: jest.fn().mockReturnValue({
              select: jest.fn().mockReturnThis(),
              orderBy,
              stream: jest.fn().mockReturnValue([assetRow]),
              transacting: jest.fn().mockReturnThis(),
            }),
            lifecycles: {
              enable: jest.fn(),
              disable: jest.fn(),
            },
          },
          ...strapiCommonProperties,
          dirs: {
            static: {
              public: publicDir,
            },
          },
        })();

        setGlobalStrapi(strapi);

        const provider = createLocalStrapiDestinationProvider({
          getStrapi: () => strapi,
          strategy: 'restore',
          restore: {
            assets: true,
            entities: {
              exclude: [],
            },
          },
        });

        await provider.bootstrap();
        await provider.beforeTransfer();

        expect(orderBy).toHaveBeenCalledWith('id');
        expect(deleteAsset).toHaveBeenCalledWith(assetRow);
      } finally {
        await rm(publicDir, { recursive: true, force: true });
      }
    });
  });

  describe('Backpressure', () => {
    test('entities write stream applies backpressure to slow down fast readables', async () => {
      const { writable: slowWritable } = createSlowWritable<IEntity>({
        highWaterMark: 1,
        delayMs: 15,
      });
      jest
        .spyOn(restoreApi, 'createEntitiesWriteStream')
        .mockReturnValue(slowWritable as ReturnType<typeof restoreApi.createEntitiesWriteStream>);

      const provider = createLocalStrapiDestinationProvider({
        getStrapi: getStrapiFactory({
          db: {
            transaction,
            lifecycles: { enable: jest.fn(), disable: jest.fn() },
          },
          ...strapiCommonProperties,
        }),
        strategy: 'restore',
        restore: { entities: { exclude: [] } },
      });
      await provider.bootstrap();

      const writeStream = provider.createEntitiesWriteStream();
      const entityChunks: IEntity[] = Array.from({ length: 25 }, (_, i) => ({
        id: i + 1,
        type: 'api::foo.foo',
        data: { title: `Entity ${i}`, documentId: `doc-${i}` },
      }));

      const { sourcePaused } = await assertWriteStreamBackpressure(writeStream, entityChunks, {
        delayMs: 15,
      });

      expect(sourcePaused).toBe(true);
    }, 5000);
  });
});
