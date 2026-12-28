import { errors } from '@strapi/utils';

import releaseController from '../release';

const mockFindPage = jest.fn();
const mockFindManyWithContentTypeEntryAttached = jest.fn();
const mockFindManyWithoutContentTypeEntryAttached = jest.fn();
const mockCountActions = jest.fn();
const mockCountNotReadyByRelease = jest.fn();
const mockCountByStatus = jest.fn();
const mockCreate = jest.fn();
const mockCreateFromSkippedEntries = jest.fn();
const mockUpdate = jest.fn();
const mockDelete = jest.fn();

jest.mock('../../utils', () => ({
  getService: jest.fn(() => ({
    findOne: jest.fn(() => ({ id: 1, createdBy: { firstname: 'test' } })),
    findPage: mockFindPage,
    findManyWithContentTypeEntryAttached: mockFindManyWithContentTypeEntryAttached,
    findManyWithoutContentTypeEntryAttached: mockFindManyWithoutContentTypeEntryAttached,
    countActions: mockCountActions,
    countNotReadyByRelease: mockCountNotReadyByRelease,
    countByStatus: mockCountByStatus,
    create: mockCreate,
    createFromSkippedEntries: mockCreateFromSkippedEntries,
    update: mockUpdate,
    delete: mockDelete,
    getContentTypesDataForActions: jest.fn(),
  })),
  getAllowedContentTypes: jest.fn(() => ['contentTypeA', 'contentTypeB']),
}));

/** The read-only helpers of the admin form extensions, as without plugins */
const noReadOnly = () => ({
  internal_markReadOnly: jest.fn(async (_form: string, entities: unknown[]) => entities),
  internal_assertNotReadOnly: jest.fn(async () => {}),
});

describe('Release controller', () => {
  describe('findPage', () => {
    it('should call findPage', async () => {
      mockFindPage.mockResolvedValue({
        results: [
          { id: 1, releasedAt: null, actions: { count: 3 } },
          { id: 2, releasedAt: '2026-10-01T00:00:00.000Z', actions: { count: 4 } },
        ],
        pagination: {},
      });
      mockCountNotReadyByRelease.mockResolvedValue(new Map([[1, 2]]));
      const statusCounts = { ready: 1, blocked: 0, failed: 0, done: 1, partial: 0, empty: 0 };
      mockCountByStatus.mockResolvedValue(statusCounts);
      mockFindManyWithContentTypeEntryAttached.mockResolvedValue([]);
      const userAbility = {
        can: jest.fn(),
      };
      const ctx = {
        state: {
          userAbility: {},
        },
        query: {
          page: 1,
          pageSize: 10,
        },
      };
      global.strapi = {
        admin: {
          services: {
            'form-extensions': noReadOnly(),
            permission: {
              createPermissionsManager: jest.fn(() => ({
                ability: userAbility,
                validateQuery: jest.fn(),
                sanitizeQuery: jest.fn(() => ctx.query),
              })),
            },
          },
        },
        db: {
          query: jest.fn().mockReturnValue({
            count: jest.fn().mockResolvedValue(2),
          }),
        },
      } as any;

      // @ts-expect-error partial context
      await releaseController.findPage(ctx);

      expect(mockFindPage).toHaveBeenCalled();
      expect(mockCountNotReadyByRelease).toHaveBeenCalledWith([1]);
      // @ts-expect-error the context gets a body
      expect(ctx.body.data.map(({ actions }) => actions.meta)).toEqual([
        { count: 3, notReadyCount: 2 },
        { count: 4 },
      ]);
      // @ts-expect-error the context gets a body
      expect(ctx.body.meta).toEqual({ pagination: {}, pendingReleasesCount: 2, statusCounts });
    });

    it('drops the plugin list filters before it validates and queries', async () => {
      mockFindPage.mockResolvedValue({ results: [], pagination: {} });
      mockCountNotReadyByRelease.mockResolvedValue(new Map());
      mockCountByStatus.mockResolvedValue({});
      const validateQuery = jest.fn();
      const sanitizeQuery = jest.fn((query) => query);
      const ctx = {
        state: { userAbility: {} },
        query: { page: 1, plugins: { spaces: { space: 'france' } } },
      };
      global.strapi = {
        admin: {
          services: {
            'form-extensions': noReadOnly(),
            permission: {
              createPermissionsManager: jest.fn(() => ({ validateQuery, sanitizeQuery })),
            },
          },
        },
        db: {
          query: jest.fn().mockReturnValue({ count: jest.fn().mockResolvedValue(0) }),
        },
      } as unknown as typeof global.strapi;

      // @ts-expect-error partial context
      await releaseController.findPage(ctx);

      expect(validateQuery).toHaveBeenCalledWith({ page: 1 });
      expect(sanitizeQuery).toHaveBeenCalledWith({ page: 1 });
      expect(mockFindPage).toHaveBeenLastCalledWith({ page: 1 });
    });
  });
  /**
   * The admin form extensions as without plugins: `plugins` leaves the body, and `save` saves.
   * The spies show what the controllers hand them
   */
  const mockFormExtensions = ({
    existing = { id: 1 },
    readOnlyReason = null,
  }: { existing?: { id: number } | null; readOnlyReason?: string | null } = {}) => {
    const saved: Array<{ entity: unknown; undo?: (entity: unknown) => unknown }> = [];
    const prepare = jest.fn(async (_form: string, { body }: { body: Record<string, unknown> }) => {
      const { plugins: _plugins, ...data } = body;

      return {
        data,
        save: jest.fn(
          async (saveEntity: () => Promise<unknown>, undo?: (e: unknown) => unknown) => {
            const entity = await saveEntity();
            saved.push({ entity, undo });

            return entity;
          }
        ),
      };
    });
    const findOne = jest.fn().mockResolvedValue(existing);
    const assertNotReadOnly = jest.fn(async () => {
      if (readOnlyReason) {
        throw new errors.ApplicationError(readOnlyReason, { readOnly: true });
      }
    });

    global.strapi = {
      admin: {
        services: {
          'form-extensions': {
            internal_prepare: prepare,
            internal_assertNotReadOnly: assertNotReadOnly,
          },
          permission: {
            createPermissionsManager: () => ({ sanitizeOutput: (value: unknown) => value }),
          },
        },
      },
      db: { query: jest.fn(() => ({ findOne })) },
    } as unknown as typeof global.strapi;

    return { prepare, saved, findOne, assertNotReadOnly };
  };

  describe('create', () => {
    beforeEach(() => {
      mockFormExtensions();
    });

    it('runs the plugin steps of the release form, and deletes the release if they fail after', async () => {
      const { prepare, saved } = mockFormExtensions();
      mockCreate.mockResolvedValue({ id: 7, name: 'Spring' });
      const ability = {};
      const ctx = {
        state: { user: { id: 1 }, userAbility: ability },
        request: {
          body: { name: 'Spring', scheduledAt: null, timezone: null, plugins: { spaces: 'fr' } },
        },
        created: jest.fn(),
      };

      // @ts-expect-error partial context
      await releaseController.create(ctx);

      expect(prepare).toHaveBeenCalledWith('release', {
        body: ctx.request.body,
        user: ctx.state.user,
        ability,
      });
      // Core never sees the plugin values
      expect(mockCreate).toHaveBeenCalledWith(
        { name: 'Spring', scheduledAt: null, timezone: null },
        { user: ctx.state.user }
      );
      await saved[0].undo?.({ id: 7 });
      expect(mockDelete).toHaveBeenCalledWith(7);
    });

    it('throws an error given bad request arguments', async () => {
      const ctx = {
        state: {
          user: {},
        },
        // Mock missing name on request
        request: {
          body: {},
        },
      };

      // @ts-expect-error partial context
      await expect(() => releaseController.create(ctx)).rejects.toThrow('name is a required field');
    });
  });

  describe('createFromSkippedEntries', () => {
    it('runs the plugin steps of the release form and keeps the carried over count', async () => {
      const { prepare, saved } = mockFormExtensions();
      mockCreateFromSkippedEntries.mockResolvedValue({ release: { id: 9 }, actionsCount: 3 });
      const ctx = {
        state: { user: { id: 1 }, userAbility: {} },
        params: { id: '4' },
        request: { body: { name: 'Retry', scheduledAt: null, timezone: null, plugins: null } },
        created: jest.fn(),
      };

      // @ts-expect-error partial context
      await releaseController.createFromSkippedEntries(ctx);

      expect(prepare).toHaveBeenCalledWith(
        'release',
        expect.objectContaining({ body: ctx.request.body, copyOf: 4 })
      );
      expect(prepare.mock.calls[0][1]).not.toHaveProperty('entityId');
      expect(mockCreateFromSkippedEntries).toHaveBeenCalledWith(
        4,
        { name: 'Retry', scheduledAt: null, timezone: null },
        { user: ctx.state.user }
      );
      expect(ctx.created).toHaveBeenCalledWith({
        data: { id: 9, actions: { meta: { count: 3 } } },
      });
      await saved[0].undo?.({ id: 9 });
      expect(mockDelete).toHaveBeenCalledWith(9);
    });
  });

  describe('createFromSkippedEntries 404', () => {
    it.each(['7e0', '2147483648'])(
      'answers 404 for the source %s, before plugins run',
      async (id) => {
        const { prepare } = mockFormExtensions();
        const ctx = { state: { user: {}, userAbility: {} }, params: { id }, request: { body: {} } };

        // @ts-expect-error partial context
        await expect(releaseController.createFromSkippedEntries(ctx)).rejects.toThrow(
          'No release found'
        );
        expect(prepare).not.toHaveBeenCalled();
      }
    );

    it('answers 404 for a missing source, before plugins run', async () => {
      const { prepare } = mockFormExtensions({ existing: null });
      const ctx = {
        state: { user: {}, userAbility: {} },
        params: { id: '4' },
        request: { body: {} },
      };

      // @ts-expect-error partial context
      await expect(releaseController.createFromSkippedEntries(ctx)).rejects.toThrow(
        'No release found'
      );
      expect(prepare).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    beforeEach(() => {
      mockFormExtensions();
    });

    it('runs the plugin steps with the matched release id', async () => {
      const { prepare } = mockFormExtensions();
      mockUpdate.mockResolvedValue({ id: 1 });
      const ctx = {
        state: { user: { id: 1 }, userAbility: {} },
        params: { id: '1' },
        request: { body: { name: 'Spring', plugins: { spaces: 'fr' } } },
      };

      // @ts-expect-error partial context
      await releaseController.update(ctx);

      expect(prepare).toHaveBeenCalledWith('release', expect.objectContaining({ entityId: 1 }));
      expect(mockUpdate).toHaveBeenCalledWith(1, { name: 'Spring' }, { user: ctx.state.user });
    });

    it.each(['7e0', '0x01', '2147483648', 'abc'])(
      'answers 404 for the route id %s, before plugins run',
      async (id) => {
        const { prepare } = mockFormExtensions();
        const ctx = {
          state: { user: {}, userAbility: {} },
          params: { id },
          request: { body: { name: 'Spring' } },
        };

        // @ts-expect-error partial context
        await expect(releaseController.update(ctx)).rejects.toThrow('No release found');
        expect(prepare).not.toHaveBeenCalled();
      }
    );

    it('answers 404 for a missing release, before plugins run', async () => {
      const { prepare } = mockFormExtensions({ existing: null });
      const ctx = {
        state: { user: {}, userAbility: {} },
        params: { id: '5' },
        request: { body: { name: 'Spring' } },
      };

      // @ts-expect-error partial context
      await expect(releaseController.update(ctx)).rejects.toThrow('No release found');
      expect(prepare).not.toHaveBeenCalled();
    });

    it('throws an error given bad request arguments', async () => {
      const ctx = {
        state: {
          user: {},
        },
        // Mock missing name on request
        request: {
          body: {
            name: '',
          },
        },
        params: {
          id: '1',
        },
      };

      // @ts-expect-error partial context
      await expect(() => releaseController.update(ctx)).rejects.toThrow('name is a required field');
    });

    it('throws an error given unknown request arguments', async () => {
      const ctx = {
        state: {
          user: {},
        },
        // Mock missing name on request
        request: {
          body: {
            name: 'Test',
            unknown: '',
          },
        },
        params: {
          id: '1',
        },
      };

      // @ts-expect-error partial context
      await expect(() => releaseController.update(ctx)).rejects.toThrow(
        'this field has unspecified keys: unknown'
      );
    });
  });

  describe('read-only release', () => {
    const MANAGED = 'Managed from the Control center';

    beforeEach(() => {
      mockUpdate.mockClear();
      mockDelete.mockClear();
    });

    it.each(['update', 'delete', 'publish'] as const)(
      'refuses %s with the reason, before anything else runs',
      async (method) => {
        const { prepare, assertNotReadOnly } = mockFormExtensions({ readOnlyReason: MANAGED });
        const ctx = {
          state: { user: { id: 1 }, userAbility: {} },
          params: { id: '1' },
          request: { body: { name: 'Spring' } },
        };

        // @ts-expect-error partial context
        await expect(releaseController[method](ctx)).rejects.toThrow(MANAGED);
        expect(assertNotReadOnly).toHaveBeenCalledWith('release', [{ id: 1 }], {
          user: ctx.state.user,
          ability: ctx.state.userAbility,
        });
        expect(prepare).not.toHaveBeenCalled();
        expect(mockUpdate).not.toHaveBeenCalled();
        expect(mockDelete).not.toHaveBeenCalled();
      }
    );

    it('refuses to create a release from the skipped entries of a read-only release', async () => {
      const { prepare, assertNotReadOnly } = mockFormExtensions({ readOnlyReason: MANAGED });
      mockCreateFromSkippedEntries.mockClear();
      const ctx = {
        state: { user: { id: 1 }, userAbility: {} },
        params: { id: '4' },
        request: { body: { name: 'Retry' } },
      };

      // @ts-expect-error partial context
      await expect(releaseController.createFromSkippedEntries(ctx)).rejects.toThrow(MANAGED);
      expect(assertNotReadOnly).toHaveBeenCalledWith('release', [{ id: 4 }], expect.anything());
      expect(prepare).not.toHaveBeenCalled();
      expect(mockCreateFromSkippedEntries).not.toHaveBeenCalled();
    });

    it.each(['delete', 'publish'] as const)(
      'answers 404 on %s for a missing release, before the read-only check',
      async (method) => {
        const { assertNotReadOnly } = mockFormExtensions({ existing: null });
        const ctx = { state: { user: {}, userAbility: {} }, params: { id: '9' } };

        // @ts-expect-error partial context
        await expect(releaseController[method](ctx)).rejects.toThrow('No release found');
        expect(assertNotReadOnly).not.toHaveBeenCalled();
      }
    );

    it('deletes a release no plugin makes read-only', async () => {
      mockFormExtensions();
      mockDelete.mockResolvedValue({ id: 1 });
      const ctx = { state: { user: {}, userAbility: {} }, params: { id: '1' } } as {
        body?: unknown;
      };

      // @ts-expect-error partial context
      await releaseController.delete(ctx);

      expect(mockDelete).toHaveBeenCalledWith(1);
      expect(ctx.body).toEqual({ data: { id: 1 } });
    });
  });

  describe('read-only marks', () => {
    it('lets plugins mark the releases of the list and the release of the details', async () => {
      const markReadOnly = jest.fn(async (_form: string, entities: Array<{ id: number }>) =>
        entities.map((entity) => ({ ...entity, readOnly: true, readOnlyReason: 'Managed' }))
      );
      mockFindPage.mockResolvedValue({
        results: [{ id: 1, releasedAt: null, actions: { count: 0 } }],
        pagination: {},
      });
      mockCountNotReadyByRelease.mockResolvedValue(new Map());
      mockCountByStatus.mockResolvedValue({});
      mockCountActions.mockResolvedValue(0);
      global.strapi = {
        admin: {
          services: {
            'form-extensions': {
              internal_markReadOnly: markReadOnly,
              internal_assertNotReadOnly: jest.fn(),
            },
            permission: {
              createPermissionsManager: jest.fn(() => ({
                validateQuery: jest.fn(),
                sanitizeQuery: jest.fn((query) => query),
              })),
            },
            user: { sanitizeUser: jest.fn() },
          },
        },
        db: { query: jest.fn(() => ({ count: jest.fn().mockResolvedValue(0) })) },
      } as unknown as typeof global.strapi;
      const state = { user: { id: 1 }, userAbility: {} };
      const listCtx = { state, query: {} } as { body?: any };
      const detailsCtx = { state, params: { id: 1 } } as { body?: any };

      // @ts-expect-error partial context
      await releaseController.findPage(listCtx);
      // @ts-expect-error partial context
      await releaseController.findOne(detailsCtx);

      expect(markReadOnly).toHaveBeenCalledWith('release', expect.any(Array), {
        user: state.user,
        ability: state.userAbility,
      });
      expect(listCtx.body.data[0]).toMatchObject({ readOnly: true, readOnlyReason: 'Managed' });
      expect(detailsCtx.body.data).toMatchObject({ readOnly: true, readOnlyReason: 'Managed' });
    });
  });

  describe('findOne', () => {
    beforeAll(() => {
      global.strapi = {
        ...global.strapi,
        admin: {
          services: {
            'form-extensions': noReadOnly(),
            user: {
              sanitizeUser: jest.fn(),
            },
          },
        },
        plugins: {
          'content-manager': {
            services: {
              'content-types': {
                findAllContentTypes: jest
                  .fn()
                  .mockReturnValue([
                    { uid: 'api::contentTypeA.contentTypeA' },
                    { uid: 'api::contentTypeB.contentTypeB' },
                  ]),
              },
              components: {
                findAllComponents: jest.fn().mockReturnValue([{ uid: 'component.component' }]),
              },
            },
          },
        },
      } as any;
    });

    it('throws an error if the release does not exists', async () => {
      const ctx = {
        state: {
          userAbility: {
            can: jest.fn(() => true),
          },
        },
        params: {
          id: 1,
        },
        user: {},
        body: {
          data: {
            actions: {
              meta: {
                count: 0,
              },
            },
            meta: {},
          },
        },
      };
      // @ts-expect-error partial context
      expect(() => releaseController.findOne(ctx).rejects.toThrow('Release not found for id: 1'));
    });

    it('should have a body with meta including actions count', async () => {
      const ctx = {
        state: {
          userAbility: {
            can: jest.fn(() => true),
          },
        },
        params: {
          id: 1,
        },
        user: {},
        body: {
          data: {
            actions: {
              meta: {
                count: 0,
              },
            },
            meta: {},
          },
        },
      };
      mockCountActions.mockResolvedValueOnce(2);
      // The release is planned: one of its publish actions isn't publishable
      mockCountNotReadyByRelease.mockResolvedValueOnce(new Map([[1, 1]]));

      // @ts-expect-error partial context
      await releaseController.findOne(ctx);
      expect(ctx.body.data.actions.meta).toEqual({
        count: 2,
        notReadyCount: 1,
      });
    });

    it('should call sanitize user', async () => {
      const ctx = {
        state: {
          userAbility: {
            can: jest.fn(() => true),
          },
        },
        params: {
          id: 1,
        },
        user: {},
      };

      mockCountNotReadyByRelease.mockResolvedValueOnce(new Map());

      // @ts-expect-error partial context
      await releaseController.findOne(ctx);
      expect(strapi.service('admin::user').sanitizeUser).toHaveBeenCalled();
    });
  });

  describe.skip('mapEntriesToReleases', () => {
    it('should throw an error if contentTypeUid or entriesIds are missing', async () => {
      const ctx = {
        query: {},
      };

      // @ts-expect-error partial context
      await expect(() => releaseController.mapEntriesToReleases(ctx)).rejects.toThrow(
        'Missing required query parameters'
      );
    });

    it('should call findManyWithContentTypeEntryAttached with correct parameters', async () => {
      const ctx = {
        query: {
          contentTypeUid: 'api::kitchensink.kitchensink',
          entriesIds: [1, 2, 3],
        },
      };

      const mockRelease = {
        id: 1,
        name: 'Test Release',
        actions: [
          {
            entry: {
              id: 1,
            },
          },
        ],
      };

      mockFindManyWithContentTypeEntryAttached.mockResolvedValue([mockRelease]);

      // @ts-expect-error partial context
      await releaseController.mapEntriesToReleases(ctx);

      expect(mockFindManyWithContentTypeEntryAttached).toHaveBeenCalledWith(
        'api::kitchensink.kitchensink',
        [1, 2, 3]
      );
    });

    it('should map entries to releases correctly', async () => {
      const ctx = {
        query: {
          contentTypeUid: 'api::kitchensink.kitchensink',
          entriesIds: [1, 2, 3],
        },
        body: { data: {} },
      };

      const mockRelease = {
        id: 1,
        name: 'Test Release',
        actions: [
          {
            entry: {
              id: 1,
            },
          },
          {
            entry: {
              id: 2,
            },
          },
        ],
      };

      mockFindManyWithContentTypeEntryAttached.mockResolvedValue([mockRelease]);

      // @ts-expect-error partial context
      await releaseController.mapEntriesToReleases(ctx);

      expect(ctx.body.data).toEqual({
        1: [{ id: 1, name: 'Test Release' }],
        2: [{ id: 1, name: 'Test Release' }],
      });
    });
  });
});
