import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Core, Struct } from '@strapi/types';

import { createController, getRouteAction } from '..';

const note = {
  uid: 'api::note.note',
  modelType: 'contentType',
  kind: 'collectionType',
  info: { singularName: 'note', pluralName: 'notes', displayName: 'Note' },
  options: {},
  attributes: { title: { type: 'string' } },
} as unknown as Struct.CollectionTypeSchema;

const auth = { strategy: { name: 'end-users' }, credentials: { id: 1 } };

const isSubjectAware = vi.fn<(auth: unknown) => boolean>(() => true);

const contentAPI = {
  permissions: { isSubjectAware },
  sanitize: {
    output: vi.fn<(data: unknown, schema?: unknown, options?: unknown) => Promise<unknown>>(
      async (data) => data
    ),
    input: vi.fn<(data: unknown, schema?: unknown, options?: unknown) => Promise<unknown>>(
      async (data) => data
    ),
    query: vi.fn<(query: unknown, schema?: unknown, options?: unknown) => Promise<unknown>>(
      async (query) => query
    ),
  },
  validate: {
    query: vi.fn(async () => {}),
    input: vi.fn<(data: unknown, schema?: unknown, options?: unknown) => Promise<void>>(
      async () => {}
    ),
  },
};

const ctxFor = (handler: unknown) =>
  ({
    query: { filters: { title: 'a' } },
    state: { auth, route: { method: 'GET', path: '/notes', handler } },
  }) as any;

describe('Core controllers: the options they give the content API', () => {
  let strictParams: unknown;

  beforeEach(() => {
    vi.clearAllMocks();
    strictParams = undefined;

    global.strapi = {
      contentAPI,
      config: {
        get: (key: string) => (key === 'api.rest.strictParams' ? strictParams : undefined),
      },
    } as unknown as Core.Strapi;
  });

  it('derives the action from the route handler', () => {
    expect(getRouteAction({ handler: 'api::note.note.findOne' })).toBe('findOne');
    expect(getRouteAction({ handler: 'plugin::end-users.me.find' })).toBe('find');
    expect(getRouteAction({ handler: 'note.update' })).toBe('update');
    expect(getRouteAction({ handler() {} })).toBeUndefined();
    expect(getRouteAction({ handler: 'api::note.note.' })).toBeUndefined();
    expect(getRouteAction(undefined)).toBeUndefined();
  });

  it('passes the derived action to sanitizeOutput', async () => {
    const controller = createController({ contentType: note });
    const data = { title: 'a' };

    await controller.sanitizeOutput(data, ctxFor('api::note.note.findOne'));

    expect(contentAPI.sanitize.output).toHaveBeenCalledWith(data, note, {
      auth,
      action: 'findOne',
    });
  });

  it('passes only auth to sanitizeOutput for a route whose handler is a function', async () => {
    const controller = createController({ contentType: note });

    await controller.sanitizeOutput(
      {},
      ctxFor(() => {})
    );

    expect(contentAPI.sanitize.output.mock.calls[0][2]).toStrictEqual({ auth });
  });

  it('passes the action with auth, route and strictParams to the query and input entry points', async () => {
    strictParams = true;

    const controller = createController({ contentType: note });
    const ctx = ctxFor('api::note.note.update');
    const expected = { auth, route: ctx.state.route, action: 'update', strictParams: true };

    await controller.sanitizeQuery(ctx);
    await controller.validateQuery(ctx);
    await controller.sanitizeInput({ title: 'b' }, ctx);
    await controller.validateInput({ title: 'b' }, ctx);

    expect(contentAPI.sanitize.query).toHaveBeenCalledWith(ctx.query, note, expected);
    expect(contentAPI.validate.query).toHaveBeenCalledWith(ctx.query, note, expected);
    expect(contentAPI.sanitize.input).toHaveBeenCalledWith({ title: 'b' }, note, expected);
    expect(contentAPI.validate.input).toHaveBeenCalledWith({ title: 'b' }, note, expected);
  });

  it('tells the input steps a write routed as update creates an entry, and only then', async () => {
    const controller = createController({ contentType: note });
    const ctx = ctxFor('api::note.note.update');

    await controller.sanitizeInput({ title: 'b' }, ctx);
    expect(contentAPI.sanitize.input.mock.calls[0][2]).not.toHaveProperty('creates');

    ctx.state.createsEntry = true;

    await controller.sanitizeInput({ title: 'b' }, ctx);
    await controller.validateInput({ title: 'b' }, ctx);

    const expected = { auth, route: ctx.state.route, action: 'update', creates: true };

    expect(contentAPI.sanitize.input).toHaveBeenLastCalledWith({ title: 'b' }, note, expected);
    expect(contentAPI.validate.input).toHaveBeenLastCalledWith({ title: 'b' }, note, expected);
    // Queries have nothing to stamp
    await controller.sanitizeQuery(ctx);
    expect(contentAPI.sanitize.query.mock.calls[0][2]).not.toHaveProperty('creates');
  });
  it('tells the input steps the core handler that runs, over the route handler name', async () => {
    const controller = createController({ contentType: note });
    const ctx = ctxFor('api::note.note.publishNow');

    await controller.sanitizeInput({ title: 'b' }, ctx);
    expect(contentAPI.sanitize.input.mock.calls[0][2]).toMatchObject({ action: 'publishNow' });

    // What the core `create` sets before its input steps, for a subject-aware caller
    ctx.state.inputAction = 'create';

    await controller.sanitizeInput({ title: 'b' }, ctx);
    await controller.validateInput({ title: 'b' }, ctx);

    expect(contentAPI.sanitize.input.mock.calls[1][2]).toMatchObject({ action: 'create' });
    expect(contentAPI.validate.input.mock.calls[0][2]).toMatchObject({ action: 'create' });

    // Queries and output keep the route's action
    await controller.sanitizeQuery(ctx);
    expect(contentAPI.sanitize.query.mock.calls[0][2]).toMatchObject({ action: 'publishNow' });
  });

  it('tells the input steps which entry an update writes, from the id of the route', async () => {
    const controller = createController({ contentType: note });
    const ctx = { ...ctxFor('api::note.note.update'), params: { id: 'doc1' } };

    await controller.sanitizeInput({ title: 'b' }, ctx);
    await controller.validateInput({ title: 'b' }, ctx);

    expect(contentAPI.sanitize.input.mock.calls[0][2]).toMatchObject({ documentId: 'doc1' });
    expect(contentAPI.validate.input.mock.calls[0][2]).toMatchObject({ documentId: 'doc1' });

    // A route with no id (a create, a single type) names none; queries don't need one
    await controller.sanitizeInput({ title: 'b' }, ctxFor('api::note.note.create'));
    expect(contentAPI.sanitize.input.mock.calls[1][2]).not.toHaveProperty('documentId');

    await controller.sanitizeQuery(ctx);
    expect(contentAPI.sanitize.query.mock.calls[0][2]).not.toHaveProperty('documentId');
  });

  describe('the locale of the request', () => {
    const optionsOf = async (query: Record<string, unknown>) => {
      const controller = createController({ contentType: note });
      const ctx = ctxFor('api::note.note.find');

      ctx.query = query;

      await controller.sanitizeQuery(ctx);
      await controller.sanitizeInput({ title: 'b' }, ctx);
      await controller.sanitizeOutput({ title: 'b' }, ctx);

      return {
        query: contentAPI.sanitize.query.mock.calls[0][2],
        input: contentAPI.sanitize.input.mock.calls[0][2],
        output: contentAPI.sanitize.output.mock.calls[0][2],
      };
    };

    it('gives the query and input steps the locale the request names', async () => {
      const { query, input } = await optionsOf({ locale: 'fr' });

      expect(query).toMatchObject({ locale: 'fr' });
      expect(input).toMatchObject({ locale: 'fr' });
    });

    it.each([[['fr', 'en']], ['']])('takes %j for all of them', async (locale) => {
      const { input } = await optionsOf({ locale });

      expect(input).toMatchObject({ locale: '*' });
    });

    it('names none when the request names none', async () => {
      const { query, input } = await optionsOf({ filters: { title: 'a' } });

      expect(query).not.toHaveProperty('locale');
      expect(input).not.toHaveProperty('locale');
    });

    it('gives the output step the auth and action only: an entry is judged by its row', async () => {
      const { output } = await optionsOf({ status: 'draft', locale: 'fr' });

      expect(output).toStrictEqual({ auth, action: 'find' });
    });
  });
});
