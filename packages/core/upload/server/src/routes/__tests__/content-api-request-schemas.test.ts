import qs from 'qs';
import * as z from 'zod/v4';
import type { Core } from '@strapi/types';

import { routes } from '../content-api';

// Same options as the query middleware of `@strapi/core` (`middlewares/query.ts`).
const QS_OPTIONS = { strictNullHandling: true, arrayLimit: 100, depth: 20 };

const getRoute = (method: Core.RouterInput['routes'][number]['method'], path: string) => {
  const route = routes().routes.find((candidate) => {
    return candidate.method === method && candidate.path === path;
  });

  if (route === undefined) {
    throw new Error(`No upload content API route for ${method} ${path}`);
  }

  return route;
};

/**
 * Parses a query string as Strapi does and validates it with the query schema of the route.
 */
const parseQuery = (method: Core.RouterInput['routes'][number]['method'], url: string) => {
  const [path, querystring = ''] = url.split('?');
  const query = getRoute(method, path).request?.query;

  if (query === undefined) {
    throw new Error(`The route ${method} ${path} declares no query schema`);
  }

  return z.object(query).safeParse(qs.parse(querystring, QS_OPTIONS));
};

const parseParams = (
  method: Core.RouterInput['routes'][number]['method'],
  path: string,
  params: Record<string, string>
) => {
  const schema = getRoute(method, path).request?.params;

  if (schema === undefined) {
    throw new Error(`The route ${method} ${path} declares no params schema`);
  }

  return z.object(schema).safeParse(params);
};

describe('Upload content API request schemas', () => {
  beforeAll(() => {
    // The routes factory builds its validator with the global `strapi`, which it does not read
    // while building the request schemas.
    global.strapi = {} as Core.Strapi;
  });

  describe('pagination', () => {
    test('is not declared on GET /files, which returns every file', () => {
      expect(getRoute('GET', '/files').request?.query).not.toHaveProperty('pagination');
    });

    test.each([
      ['GET', '/files/page?pagination[page]=1&pagination[pageSize]=10'],
      ['GET', '/files/page?pagination[page]=2'],
      ['GET', '/folders?pagination[start]=0&pagination[limit]=-1'],
      ['GET', '/files/page?pagination[start]=10&pagination[limit]=5&pagination[withCount]=false'],
      ['GET', '/files/page?pagination[pageSize]=50'],
      ['GET', '/folders?pagination[page]=3&pagination[pageSize]=25&pagination[withCount]=true'],
    ] as const)('accepts %s %s', (method, url) => {
      const result = parseQuery(method, url);

      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);
    });

    test('converts query string values to numbers and booleans', () => {
      const result = parseQuery(
        'GET',
        '/files/page?pagination[page]=2&pagination[pageSize]=10&pagination[withCount]=false'
      );

      expect(result.data).toEqual({ pagination: { page: 2, pageSize: 10, withCount: false } });
    });

    test.each([
      ['GET', '/files/page?pagination[start]=', {}],
      ['GET', '/files/page?pagination[page]=&pagination[pageSize]=10', { pageSize: 10 }],
      ['GET', '/folders?pagination[limit]', {}],
      ['GET', '/files/page?pagination[page]=2&pagination[start]=', { page: 2 }],
      ['GET', '/files/page?pagination', {}],
      ['GET', '/folders?pagination=', {}],
    ] as const)('treats an empty pagination value as absent on %s %s', (method, url, expected) => {
      const result = parseQuery(method, url);

      expect(result.error).toBeUndefined();
      // toStrictEqual: an empty member must leave no key, not an undefined one
      expect(result.data).toStrictEqual({ pagination: expected });
    });

    test.each([
      ['GET', '/files/page?pagination[page]=1&pagination[limit]=10'],
      ['GET', '/files/page?pagination[page]=0'],
      ['GET', '/folders?pagination[limit]=-2'],
      ['GET', '/folders?pagination[start]=abc'],
    ] as const)('rejects %s %s', (method, url) => {
      expect(parseQuery(method, url).success).toBe(false);
    });
  });

  describe('other query parameters', () => {
    test.each([
      ['GET', '/files?sort=createdAt:desc'],
      ['GET', '/files?filters[mime][$contains]=image'],
      ['GET', '/files/page?sort=createdAt:desc&filters[mime][$contains]=image'],
      ['GET', '/folders?sort=createdAt:desc&filters[name][$eq]=photos'],
      ['POST', '/?id=5'],
    ] as const)('accepts %s %s', (method, url) => {
      expect(parseQuery(method, url).success).toBe(true);
    });
  });

  describe('file and folder ids', () => {
    test.each([
      ['GET', '/files/:id'],
      ['DELETE', '/files/:id'],
      ['GET', '/folders/:id'],
    ] as const)('accepts a numeric id and a documentId on %s %s', (method, path) => {
      expect(parseParams(method, path, { id: '5' }).success).toBe(true);
      expect(parseParams(method, path, { id: 'pvc6kw53d1ox7evkmwbpaxs0' }).success).toBe(true);
    });

    test('keeps a numeric file id a string', () => {
      // Coercing it would turn the documentId-or-id value "5" into the number 5.
      const result = parseParams('GET', '/files/:id', { id: '5' });

      expect(result.data).toEqual({ id: '5' });
    });
  });
});
