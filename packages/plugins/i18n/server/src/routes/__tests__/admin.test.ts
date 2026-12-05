import adminRoutes from '../admin';

const findRoute = (method: string, path: string) =>
  adminRoutes.routes.find((route) => route.method === method && route.path === path);

describe('i18n admin settings routes', () => {
  test('GET /settings only requires an authenticated admin', () => {
    expect(findRoute('GET', '/settings')?.config.policies).toEqual(['admin::isAuthenticatedAdmin']);
  });

  test('PUT /settings requires the locale update permission', () => {
    expect(findRoute('PUT', '/settings')?.config.policies).toEqual([
      'admin::isAuthenticatedAdmin',
      {
        name: 'plugin::content-manager.hasPermissions',
        config: { actions: ['plugin::i18n.locale.update'] },
      },
    ]);
  });
});
