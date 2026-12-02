import hasPermissions from '../hasPermissions';

const READ = 'plugin::content-manager.explorer.read';

const run = (model: string, can: jest.Mock) =>
  hasPermissions.handler(
    { params: { model }, state: { userAbility: { can } } } as any,
    { actions: [READ] } as any,
    {} as any
  );

describe('hasPermissions policy', () => {
  beforeEach(() => {
    global.strapi = {
      contentTypes: {
        'api::article.article': { uid: 'api::article.article' },
        'plugin::users-permissions.role': {
          uid: 'plugin::users-permissions.role',
          pluginOptions: { 'content-manager': { visible: false } },
        },
      },
    } as any;
  });

  test('authorizes a displayed content type the user can access', () => {
    const can = jest.fn(() => true);

    expect(run('api::article.article', can)).toBe(true);
    expect(can).toHaveBeenCalledWith(READ, 'api::article.article');
  });

  test('refuses a displayed content type the user cannot access', () => {
    expect(
      run(
        'api::article.article',
        jest.fn(() => false)
      )
    ).toBe(false);
  });

  test('refuses a hidden content type even when the user holds the permission', () => {
    const can = jest.fn(() => true);

    expect(run('plugin::users-permissions.role', can)).toBe(false);
    expect(can).not.toHaveBeenCalled();
  });
});
