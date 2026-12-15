import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/v4';

import type { Context } from 'koa';
import type { Core } from '@strapi/types';

import componentsController from '../../controllers/components';
import createRoutes from '../content-api';

const componentService = vi.hoisted(() => ({
  formatComponent: vi.fn((component: { uid: string }) => ({ uid: component.uid })),
}));

vi.mock('../../utils', () => ({
  getService: vi.fn(() => componentService),
}));

type RequestSchemas = {
  params?: Record<string, z.ZodType>;
};

const findRequest = (method: string, path: string): RequestSchemas => {
  const routes: Core.RouterInput['routes'] = createRoutes().routes;
  const route = routes.find((candidate) => candidate.method === method && candidate.path === path);

  if (route === undefined) {
    throw new Error(`Route ${method} ${path} not found`);
  }

  return (route.request ?? {}) as RequestSchemas;
};

describe('Content-Type Builder content API: GET /components/:uid', () => {
  const params = z.object(findRequest('GET', '/components/:uid').params ?? {});

  it.each(['default.closingperiod', 'shared.seo', 'my-category.my_component'])(
    'accepts uid=%s',
    (uid) => {
      expect(params.safeParse({ uid }).success).toBe(true);
    }
  );

  // The schema does not check the uid format: the handler answers 404 for a uid it does not know
  const unknownUids = [
    'unknown',
    'default',
    'not a uid',
    'api::article.article',
    // Object.prototype keys
    'constructor',
    '__proto__',
    'toString',
    'hasOwnProperty',
    // Dotted paths into a known component
    'default.closingperiod.uid',
    'default.closingperiod.attributes',
  ];

  it.each(unknownUids)('lets uid=%s reach the handler', (uid) => {
    expect(params.safeParse({ uid }).success).toBe(true);
  });

  describe('handler', () => {
    const closingPeriod = {
      uid: 'default.closingperiod',
      category: 'default',
      attributes: {},
    };

    const createContext = (uid: string) =>
      ({ params: { uid }, send: vi.fn() }) as unknown as Context & {
        send: ReturnType<typeof vi.fn>;
      };

    beforeEach(() => {
      vi.clearAllMocks();
      vi.stubGlobal('strapi', { components: { [closingPeriod.uid]: closingPeriod } });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each(unknownUids)('answers 404 component.notFound for uid=%s', async (uid) => {
      const ctx = createContext(uid);

      await componentsController.getComponent(ctx);

      expect(ctx.send).toHaveBeenCalledWith({ error: 'component.notFound' }, 404);
      expect(componentService.formatComponent).not.toHaveBeenCalled();
    });

    it('answers the component for a known uid', async () => {
      const ctx = createContext(closingPeriod.uid);

      await componentsController.getComponent(ctx);

      expect(ctx.send).toHaveBeenCalledWith({ data: { uid: closingPeriod.uid } });
    });
  });
});
