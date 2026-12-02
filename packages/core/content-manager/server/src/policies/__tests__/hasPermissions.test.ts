import hasPermissions from '../hasPermissions';

const READ = 'plugin::content-manager.explorer.read';

const run = (model: string, can: jest.Mock) =>
  hasPermissions.handler(
    { params: { model }, state: { userAbility: { can } } } as any,
    { actions: [READ] } as any,
    {} as any
  );

describe('hasPermissions policy', () => {
  test('authorizes when the user holds the permission on the model', () => {
    const can = jest.fn(() => true);

    expect(run('api::article.article', can)).toBe(true);
    expect(can).toHaveBeenCalledWith(READ, 'api::article.article');
  });

  test('refuses when the user does not hold the permission on the model', () => {
    expect(
      run(
        'api::article.article',
        jest.fn(() => false)
      )
    ).toBe(false);
  });
});
