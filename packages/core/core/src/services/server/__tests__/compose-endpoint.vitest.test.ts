import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errors } from '@strapi/utils';
import type { Core, Struct } from '@strapi/types';

import createEndpointComposer from '../compose-endpoint';
import { createController } from '../../../core-api/controller';

const NOTE = 'api::note.note';
const HOME = 'api::home.home';

const schemaOf = (uid: string, kind: string, name: string) =>
  ({
    uid,
    modelType: 'contentType',
    kind,
    info: { singularName: name, pluralName: `${name}s`, displayName: name },
    options: {},
    attributes: { title: { type: 'string' } },
  }) as unknown as Struct.ContentTypeSchema;

const note = schemaOf(NOTE, 'collectionType', 'note') as Struct.CollectionTypeSchema;
const home = schemaOf(HOME, 'singleType', 'home') as Struct.SingleTypeSchema;

const auth = { strategy: { name: 'end-users' }, credentials: { id: 1 } };

type Mock = ReturnType<typeof vi.fn>;

describe('Server: the stored entry is checked before an update or delete route runs', () => {
  let subjectAware: boolean;
  let filters: unknown;
  let filtersFor: Mock;
  let assertEntry: Mock;
  let findFirst: Mock;
  let controllers: Record<string, any>;
  let handled: string[];

  beforeEach(() => {
    subjectAware = true;
    // The caller's permission has a condition, unless a test says otherwise
    filters = { owner: { id: 1 } };
    filtersFor = vi.fn(() => filters);
    handled = [];
    assertEntry = vi.fn(async () => {});
    findFirst = vi.fn(async () => ({ documentId: 'h1' }));
    controllers = {};

    global.strapi = {
      get: vi.fn((name: string) =>
        name === 'auth'
          ? {
              async authenticate(ctx: any, next: () => unknown) {
                ctx.state.auth = auth;

                return next();
              },
              verify: vi.fn(),
            }
          : { resolve: () => [] }
      ),
      contentType: vi.fn((uid: string) => ({ [NOTE]: note, [HOME]: home })[uid]),
      controller: vi.fn((uid: string) => controllers[uid]),
      db: { query: vi.fn(() => ({ findOne: findFirst })) },
      contentAPI: {
        permissions: {
          isSubjectAware: vi.fn(() => subjectAware),
          assertEntry,
          checker: { filtersFor },
        },
      },
    } as unknown as Core.Strapi;
  });

  /** An action that says it ran, and what the entry check had done before it */
  const handlerNamed = (name: string) =>
    vi.fn(async (ctx: any) => {
      handled.push(name);
      ctx.status = 200;
    });

  /** Composes the route and runs a request through it */
  const run = async (
    route: Partial<Core.Route> & { handler: Core.Route['handler'] },
    ctx: { params?: Record<string, string>; query?: Record<string, unknown> } = {}
  ) => {
    let composed: ((ctx: unknown) => Promise<void>) | undefined;
    const take = (_path: string, handler: typeof composed) => {
      composed = handler;
    };
    const router = { put: take, delete: take, post: take, get: take };

    createEndpointComposer(global.strapi)(
      {
        method: 'PUT',
        path: `/notes/:id`,
        info: { type: 'content-api' },
        ...route,
      } as Core.Route,
      { router } as never
    );

    const request = { state: {}, params: { id: 'a1' }, query: {}, ...ctx };

    await composed!(request);

    return request;
  };

  describe('a route whose controller overrides the action', () => {
    beforeEach(() => {
      controllers[NOTE] = { update: handlerNamed('update'), delete: handlerNamed('delete') };
    });

    it.each(['update', 'delete'])(
      'checks the entry of the route id, in the request locale, before the %s handler',
      async (action) => {
        await run(
          { method: action === 'update' ? 'PUT' : 'DELETE', handler: `${NOTE}.${action}` },
          { query: { locale: 'fr' } }
        );

        expect(assertEntry).toHaveBeenCalledWith(auth, action, NOTE, 'a1', { locale: 'fr' });
        expect(handled).toEqual([action]);
        expect(assertEntry.mock.invocationCallOrder[0]).toBeLessThan(
          controllers[NOTE][action].mock.invocationCallOrder[0]
        );
      }
    );

    it('refuses with the 404 of the check, and never runs the handler', async () => {
      assertEntry.mockRejectedValue(new errors.NotFoundError('Not Found'));

      await expect(run({ handler: `${NOTE}.update` })).rejects.toBeInstanceOf(errors.NotFoundError);
      expect(handled).toEqual([]);
    });

    it('passes the locale as it came: a list names several locales to check', async () => {
      await run({ handler: `${NOTE}.update` }, { query: { locale: ['fr', 'de'] } });

      expect(assertEntry.mock.calls[0][4]).toEqual({ locale: ['fr', 'de'] });
    });

    it('runs after the policies and the route middlewares, which may rewrite the id', async () => {
      await run({
        handler: `${NOTE}.update`,
        config: {
          middlewares: [
            async (ctx: any, next: () => unknown) => {
              ctx.params.id = 'rewritten';

              return next();
            },
          ],
        },
      });

      expect(assertEntry.mock.calls[0][3]).toBe('rewritten');
    });

    it('asks nothing, looks nothing up, of a caller that is not subject-aware', async () => {
      subjectAware = false;

      await run({ handler: `${NOTE}.update` });

      expect(assertEntry).not.toHaveBeenCalled();
      expect(findFirst).not.toHaveBeenCalled();
      expect(handled).toEqual(['update']);
    });

    it('is left out by a route that sets entryCheck to false', async () => {
      await run({ handler: `${NOTE}.update`, config: { entryCheck: false } });

      expect(assertEntry).not.toHaveBeenCalled();
      expect(handled).toEqual(['update']);
    });

    it('is on for a route that sets entryCheck to true', async () => {
      await run({ handler: `${NOTE}.update`, config: { entryCheck: true } });

      expect(assertEntry).toHaveBeenCalled();
    });

    it('is not for a collection route with no id param', async () => {
      await run({ handler: `${NOTE}.update`, path: '/notes/bulk' });

      expect(assertEntry).not.toHaveBeenCalled();
    });

    it.each([
      ['/notes/:id '],
      ['/notes/:id.json'],
      ['/notes/:id(\\d+)'],
      ['/notes/:id/publish'],
      ['/by-:id'],
    ])('is for the id param of the path %s', async (path) => {
      await run({ handler: `${NOTE}.update`, path });

      expect(assertEntry).toHaveBeenCalled();
    });

    it('is not for a path whose param only starts with id', async () => {
      await run({ handler: `${NOTE}.update`, path: '/notes/:identifier' });

      expect(assertEntry).not.toHaveBeenCalled();
    });

    describe('with the short handler form of a route under src/api', () => {
      it.each(['update', 'delete'])('checks the entry before the %s handler', async (action) => {
        await run({
          method: action === 'update' ? 'PUT' : 'DELETE',
          handler: `note.${action}`,
          info: { type: 'content-api', apiName: 'note' } as never,
        });

        expect(assertEntry).toHaveBeenCalledWith(auth, action, NOTE, 'a1', { locale: undefined });
        expect(handled).toEqual([action]);
      });

      it('names a controller of the api with its own name', async () => {
        controllers['api::note.custom'] = { update: handlerNamed('custom') };

        await run({
          handler: 'custom.update',
          info: { type: 'content-api', apiName: 'note' } as never,
        });

        // `api::note.custom` is not a content type
        expect(assertEntry).not.toHaveBeenCalled();
        expect(handled).toEqual(['custom']);
      });

      it('is not for a short name with no api name', async () => {
        controllers.note = { update: handlerNamed('bare') };

        await run({ handler: 'note.update' });

        expect(assertEntry).not.toHaveBeenCalled();
      });
    });

    describe('for a caller whose permission has no condition', () => {
      beforeEach(() => {
        filters = {};
      });

      it.each(['a1', '42'])('does nothing for the id %s', async (id) => {
        await run({ handler: `${NOTE}.update` }, { params: { id } });

        expect(assertEntry).not.toHaveBeenCalled();
        expect(findFirst).not.toHaveBeenCalled();
        expect(handled).toEqual(['update']);
      });

      it('still refuses a caller that is denied', async () => {
        filters = null;
        assertEntry.mockRejectedValue(new errors.NotFoundError('Not Found'));

        await expect(run({ handler: `${NOTE}.update` })).rejects.toBeInstanceOf(
          errors.NotFoundError
        );
        expect(assertEntry).toHaveBeenCalled();
        expect(handled).toEqual([]);
      });

      it('still refuses the deny filter', async () => {
        filters = { id: { $null: true } };

        await run({ handler: `${NOTE}.update` });

        expect(assertEntry).toHaveBeenCalled();
      });
    });

    it('checks a restricted caller', async () => {
      filters = { owner: { id: 1 } };

      await run({ handler: `${NOTE}.update` });

      expect(filtersFor).toHaveBeenCalledWith(auth, 'update', NOTE);
      expect(assertEntry).toHaveBeenCalled();
    });

    it.each([
      ['a create', 'POST', `${NOTE}.create`],
      ['a read', 'GET', `${NOTE}.findOne`],
    ])('is not for %s', async (_name, method, handler) => {
      controllers[NOTE].create = handlerNamed('create');
      controllers[NOTE].findOne = handlerNamed('findOne');

      await run({ method: method as never, handler });

      expect(assertEntry).not.toHaveBeenCalled();
    });

    it('is not for a route that is not a content-api route, or whose handler is not a core-style name', async () => {
      controllers['api::note.custom'] = { update: handlerNamed('custom') };
      controllers['plugin::x.y'] = { update: handlerNamed('plugin') };

      await run({ handler: `${NOTE}.update`, info: { type: 'admin' } as never });
      await run({ handler: 'api::note.custom.update' });
      await run({ handler: 'plugin::x.y.update' });
      await run({ handler: handlerNamed('function') as never });

      expect(assertEntry).not.toHaveBeenCalled();
    });
  });

  describe('a route whose controller action is the core one', () => {
    /** A strapi where the core action's write is a mock that says it ran */
    const withWrite = () => {
      const write = vi.fn(async () => ({ documentId: 'a1' }));

      Object.assign(global.strapi, {
        config: { get: () => undefined },
        contentAPI: {
          permissions: {
            isSubjectAware: vi.fn(() => subjectAware),
            assertEntry,
            write,
            checker: { filtersFor },
          },
          sanitize: { output: async (data: unknown) => data },
        },
      });

      return write;
    };

    it('is not checked twice: the action checks the entry itself', async () => {
      const write = withWrite();
      controllers[NOTE] = createController({ contentType: note });

      await run({ handler: `${NOTE}.update` });
      await run({ method: 'DELETE', handler: `${NOTE}.delete` });

      expect(write).toHaveBeenCalledTimes(2);
      expect(assertEntry).not.toHaveBeenCalled();
    });

    it('is checked when a project overrides the action, even one that calls the core action', async () => {
      const write = withWrite();
      const core = createController({ contentType: note }) as any;
      const coreUpdate = core.update;
      controllers[NOTE] = Object.assign(Object.create(core), {
        async update(ctx: any) {
          handled.push('override');

          return coreUpdate.call(this, ctx);
        },
      });

      await run({ handler: `${NOTE}.update` });

      expect(assertEntry).toHaveBeenCalledWith(auth, 'update', NOTE, 'a1', { locale: undefined });
      expect(handled).toEqual(['override']);
      expect(write).toHaveBeenCalled();
    });
  });

  describe('a single type', () => {
    beforeEach(() => {
      controllers[HOME] = { update: handlerNamed('update'), delete: handlerNamed('delete') };
    });

    it('checks the document of the type, which a route with no id has', async () => {
      await run({ method: 'PUT', path: '/home', handler: `${HOME}.update` });
      await run({ method: 'DELETE', path: '/home', handler: `${HOME}.delete` });

      expect(assertEntry.mock.calls.map((call) => call.slice(1, 4))).toEqual([
        ['update', HOME, 'h1'],
        ['delete', HOME, 'h1'],
      ]);
    });

    it('lets an update through when there is no document yet: it creates it', async () => {
      findFirst.mockResolvedValue(null);

      await run({ method: 'PUT', path: '/home', handler: `${HOME}.update` });

      expect(assertEntry).not.toHaveBeenCalled();
      expect(handled).toEqual(['update']);
    });

    it('answers 404 to a delete when there is no document, as a refused one does', async () => {
      findFirst.mockResolvedValue(null);

      await expect(
        run({ method: 'DELETE', path: '/home', handler: `${HOME}.delete` })
      ).rejects.toBeInstanceOf(errors.NotFoundError);
      expect(handled).toEqual([]);
    });

    describe('for a caller whose permission has no condition', () => {
      beforeEach(() => {
        filters = {};
      });

      it('looks nothing up, and runs both handlers, even with no document', async () => {
        findFirst.mockResolvedValue(null);

        await run({ method: 'PUT', path: '/home', handler: `${HOME}.update` });
        await run({ method: 'DELETE', path: '/home', handler: `${HOME}.delete` });

        expect(findFirst).not.toHaveBeenCalled();
        expect(assertEntry).not.toHaveBeenCalled();
        expect(handled).toEqual(['update', 'delete']);
      });

      it('still refuses a caller that is denied, and a delete with no document is a 404', async () => {
        filters = null;
        findFirst.mockResolvedValue(null);

        await expect(
          run({ method: 'DELETE', path: '/home', handler: `${HOME}.delete` })
        ).rejects.toBeInstanceOf(errors.NotFoundError);
        expect(handled).toEqual([]);
      });
    });

    it('looks nothing up for a caller that is not subject-aware', async () => {
      subjectAware = false;

      await run({ method: 'DELETE', path: '/home', handler: `${HOME}.delete` });

      expect(findFirst).not.toHaveBeenCalled();
      expect(handled).toEqual(['delete']);
    });
  });
});
