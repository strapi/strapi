import { describe, expect, it } from 'vitest';
import * as z from 'zod/v4';

import type { Core } from '@strapi/types';

import createRoutes from '../content-api';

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

    // A malformed uid must reach the handler, which answers 404 contentType.notFound
    it.each(['unknown', 'api::article', 'not a uid'])('lets uid=%s reach the handler', (uid) => {
      expect(params.safeParse({ uid }).success).toBe(true);
    });
  });
});
