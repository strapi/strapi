import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/v4';

import type { Context } from 'koa';
import type { Core } from '@strapi/types';

import contentTypesController from '../../controllers/content-types';
import createRoutes from '../content-api';

const contentTypeService = vi.hoisted(() => ({
  formatContentType: vi.fn((contentType: { uid: string }) => ({ uid: contentType.uid })),
}));

vi.mock('../../utils', () => ({
  getService: vi.fn(() => contentTypeService),
}));

type RequestSchemas = {
  query?: Record<string, z.ZodType>;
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

describe('Content-Type Builder content API route schemas', () => {
  describe('GET /content-types', () => {
    const query = z.object(findRequest('GET', '/content-types').query ?? {});

    it('accepts a request without kind, which returns every content type', () => {
      expect(query.safeParse({}).success).toBe(true);
    });

    it.each(['collectionType', 'singleType'])('accepts kind=%s', (kind) => {
      expect(query.safeParse({ kind }).success).toBe(true);
    });

    it('rejects an unknown kind', () => {
      expect(query.safeParse({ kind: 'unknown' }).success).toBe(false);
    });
  });

  describe('GET /content-types/:uid', () => {
    const params = z.object(findRequest('GET', '/content-types/:uid').params ?? {});

    it.each(['api::article.article', 'plugin::users-permissions.user', 'admin::user'])(
      'accepts uid=%s',
      (uid) => {
        expect(params.safeParse({ uid }).success).toBe(true);
      }
    );

    // The schema does not check the uid format: the handler answers 404 for a uid it does not know
    const unknownUids = [
      'unknown',
      'api::article',
      'not a uid',
      // Object.prototype keys
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
      // Dotted paths into a known content type
      'admin::user.uid',
      'admin::user.attributes',
    ];

    it.each(unknownUids)('lets uid=%s reach the handler', (uid) => {
      expect(params.safeParse({ uid }).success).toBe(true);
    });

    describe('handler', () => {
      const article = { uid: 'api::article.article', kind: 'collectionType', pluginOptions: {} };
      const user = {
        uid: 'admin::user',
        kind: 'collectionType',
        attributes: {},
        pluginOptions: {},
      };

      const createContext = (uid: string) =>
        ({ params: { uid }, send: vi.fn() }) as unknown as Context & {
          send: ReturnType<typeof vi.fn>;
        };

      beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('strapi', { contentTypes: { [article.uid]: article, [user.uid]: user } });
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      it.each(unknownUids)('answers 404 contentType.notFound for uid=%s', (uid) => {
        const ctx = createContext(uid);

        contentTypesController.getContentType(ctx);

        expect(ctx.send).toHaveBeenCalledWith({ error: 'contentType.notFound' }, 404);
        expect(contentTypeService.formatContentType).not.toHaveBeenCalled();
      });

      it('answers the content type for a known uid', () => {
        const ctx = createContext(article.uid);

        contentTypesController.getContentType(ctx);

        expect(ctx.send).toHaveBeenCalledWith({ data: { uid: article.uid } });
      });
    });
  });
});
