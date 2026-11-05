import { describe, expect, test, vi } from 'vitest';
import { createStrapiMock } from '../../../tests/utils';
import createUsersPermissionsService from '../users-permissions';

describe('Users-Permissions service', () => {
  describe('syncPermissions', () => {
    test('skips controllers that are undefined and deletes stale permissions', async () => {
      const deletePermission = vi.fn().mockResolvedValue({});
      const queries = {
        'plugin::users-permissions.role': { findMany: vi.fn().mockResolvedValue([]) },
        'plugin::users-permissions.permission': {
          findMany: vi
            .fn()
            .mockResolvedValue([
              { action: 'api::article.article.find' },
              { action: 'api::article.stale.find' },
            ]),
          delete: deletePermission,
        },
      };

      const strapi = createStrapiMock({
        db: { query: vi.fn((uid: keyof typeof queries) => queries[uid]) },
        apis: {
          article: {
            controllers: { article: { find() {} }, empty: undefined },
          },
        },
        plugins: {
          'qa-plugin': { controllers: { empty: undefined } },
        },
      });

      await createUsersPermissionsService({ strapi }).syncPermissions();

      expect(deletePermission).toHaveBeenCalledTimes(1);
      expect(deletePermission).toHaveBeenCalledWith({
        where: { action: 'api::article.stale.find' },
      });
    });
  });

  describe('getRoutes', () => {
    const contentApiRoute = (path: string, handler: string) => ({
      method: 'GET',
      path,
      handler,
      info: { type: 'content-api' },
    });

    const createStrapi = ({
      apis = {},
      plugins = {},
    }: {
      apis?: Record<string, unknown>;
      plugins?: Record<string, unknown>;
    }) => createStrapiMock({ apis, plugins, config: { get: vi.fn(() => '/api') } });

    test('skips an API or plugin router object without routes', async () => {
      const strapi = createStrapi({
        apis: {
          article: {
            routes: {
              article: { routes: [contentApiRoute('/articles', 'api::article.article.find')] },
              empty: {},
            },
          },
        },
        plugins: {
          'my-plugin': {
            routes: {
              'content-api': {
                routes: [contentApiRoute('/things', 'plugin::my-plugin.thing.find')],
              },
              admin: {},
            },
          },
          'other-plugin': { routes: { 'content-api': {} } },
        },
      });

      const routes = await createUsersPermissionsService({ strapi }).getRoutes();

      expect(routes).toEqual({
        'api::article': [expect.objectContaining({ path: '/api/articles', method: 'GET' })],
        'plugin::my-plugin': [expect.objectContaining({ path: '/api/my-plugin/things' })],
      });
    });

    test('skips a route without info', async () => {
      const strapi = createStrapi({
        apis: {
          article: {
            routes: {
              article: {
                routes: [
                  contentApiRoute('/articles', 'api::article.article.find'),
                  { method: 'GET', path: '/late', handler: 'api::article.article.late' },
                ],
              },
            },
          },
        },
        plugins: {
          'my-plugin': {
            routes: {
              'content-api': {
                routes: [
                  contentApiRoute('/things', 'plugin::my-plugin.thing.find'),
                  { method: 'GET', path: '/late', handler: 'plugin::my-plugin.thing.late' },
                ],
              },
            },
          },
        },
      });

      const routes = await createUsersPermissionsService({ strapi }).getRoutes();

      expect(routes).toEqual({
        'api::article': [expect.objectContaining({ path: '/api/articles' })],
        'plugin::my-plugin': [expect.objectContaining({ path: '/api/my-plugin/things' })],
      });
    });
  });
});
