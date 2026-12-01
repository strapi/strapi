'use strict';

const createUsersPermissionsService = require('../users-permissions');

describe('Users-Permissions service', () => {
  describe('syncPermissions', () => {
    test('skips controllers that are undefined and deletes stale permissions', async () => {
      const deletePermission = jest.fn().mockResolvedValue({});
      const queries = {
        'plugin::users-permissions.role': { findMany: jest.fn().mockResolvedValue([]) },
        'plugin::users-permissions.permission': {
          findMany: jest
            .fn()
            .mockResolvedValue([
              { action: 'api::article.article.find' },
              { action: 'api::article.stale.find' },
            ]),
          delete: deletePermission,
        },
      };

      const strapi = {
        db: { query: jest.fn((uid) => queries[uid]) },
        apis: {
          article: {
            controllers: { article: { find() {} }, empty: undefined },
          },
        },
        plugins: {
          'qa-plugin': { controllers: { empty: undefined } },
        },
      };

      await createUsersPermissionsService({ strapi }).syncPermissions();

      expect(deletePermission).toHaveBeenCalledTimes(1);
      expect(deletePermission).toHaveBeenCalledWith({
        where: { action: 'api::article.stale.find' },
      });
    });
  });

  describe('getRoutes', () => {
    const contentApiRoute = (path, handler) => ({
      method: 'GET',
      path,
      handler,
      info: { type: 'content-api' },
    });

    const createStrapi = ({ apis = {}, plugins = {} }) => ({
      apis,
      plugins,
      config: { get: jest.fn(() => '/api') },
    });

    test('skips an API router object without routes', async () => {
      const strapi = createStrapi({
        apis: {
          article: {
            routes: {
              article: { routes: [contentApiRoute('/articles', 'api::article.article.find')] },
              empty: {},
            },
          },
        },
      });

      const routes = await createUsersPermissionsService({ strapi }).getRoutes();

      expect(routes).toEqual({
        'api::article': [expect.objectContaining({ path: '/api/articles', method: 'GET' })],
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

    test('reads API routers exported as an array, and plugin routes declared as an array', async () => {
      const strapi = createStrapi({
        apis: {
          article: {
            routes: { article: [contentApiRoute('/articles', 'api::article.article.find')] },
          },
        },
        plugins: {
          'my-plugin': {
            routes: [contentApiRoute('/things', 'plugin::my-plugin.thing.find')],
          },
          'other-plugin': { routes: { 'content-api': {} } },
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
