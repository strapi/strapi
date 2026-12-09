'use strict';

const strategy = require('../users-permissions');
const { getService } = require('../../utils');

jest.mock('../../utils', () => ({ getService: jest.fn() }));

describe('users-permissions strategy', () => {
  const previousStrapi = global.strapi;

  afterEach(() => {
    global.strapi = previousStrapi ?? {};
    jest.clearAllMocks();
  });

  it.each([false, true])(
    'passes only the permission to the mapper (authenticated: %s)',
    async (authenticated) => {
      const permissions = [{ action: 'article.find' }, { action: 'article.findOne' }];
      const toContentAPIPermission = jest.fn((permission) => ({ ...permission, subject: null }));
      const ability = { can: jest.fn() };
      const generateAbility = jest.fn().mockResolvedValue(ability);
      const user = { id: 1, confirmed: true, blocked: false, role: { id: 2 } };
      const services = {
        jwt: { getToken: jest.fn().mockResolvedValue(authenticated ? { id: user.id } : null) },
        user: { fetchAuthenticatedUser: jest.fn().mockResolvedValue(user) },
        permission: {
          findRolePermissions: jest.fn().mockResolvedValue(permissions),
          findPublicPermissions: jest.fn().mockResolvedValue(permissions),
          toContentAPIPermission,
        },
      };
      getService.mockImplementation((name) => services[name]);
      global.strapi = {
        store: () => ({ get: jest.fn().mockResolvedValue({ email_confirmation: true }) }),
        contentAPI: { permissions: { engine: { generateAbility } } },
      };
      const ctx = { state: {} };

      const result = await strategy.authenticate(ctx);

      expect(result).toEqual({
        authenticated: true,
        credentials: authenticated ? user : null,
        ability,
      });
      expect(toContentAPIPermission.mock.calls).toEqual(
        permissions.map((permission) => [permission])
      );
      expect(generateAbility).toHaveBeenCalledWith(
        permissions.map((permission) => ({ ...permission, subject: null }))
      );
    }
  );

  it('generates an empty ability when the role permissions resolve to null', async () => {
    // The role can be deleted between fetching the user and loading its permissions.
    const generateAbility = jest.fn().mockResolvedValue({ can: jest.fn() });
    const user = { id: 1, confirmed: true, blocked: false, role: { id: 2 } };
    const services = {
      jwt: { getToken: jest.fn().mockResolvedValue({ id: user.id }) },
      user: { fetchAuthenticatedUser: jest.fn().mockResolvedValue(user) },
      permission: {
        findRolePermissions: jest.fn().mockResolvedValue(null),
        toContentAPIPermission: jest.fn(),
      },
    };
    getService.mockImplementation((name) => services[name]);
    global.strapi = {
      store: () => ({ get: jest.fn().mockResolvedValue({ email_confirmation: true }) }),
      contentAPI: { permissions: { engine: { generateAbility } } },
    };

    await strategy.authenticate({ state: {} });

    expect(generateAbility).toHaveBeenCalledWith([]);
  });

  it.each([{ scope: 'article.find' }, { scope: ['article.find', 'article.findOne'] }])(
    'checks every requested scope: %s',
    async ({ scope }) => {
      const can = jest.fn().mockReturnValue(true);

      await expect(strategy.verify({ ability: { can } }, { scope })).resolves.toBeUndefined();

      const scopes = Array.isArray(scope) ? scope : [scope];
      expect(can.mock.calls).toEqual(scopes.map((action) => [action]));
    }
  );

  it('rejects a scope array when any action is forbidden', async () => {
    const can = jest.fn((action) => action === 'article.find');

    await expect(
      strategy.verify({ ability: { can } }, { scope: ['article.find', 'article.delete'] })
    ).rejects.toThrow('Forbidden');
  });

  it('rejects sparse scope entries instead of skipping authorization', async () => {
    // Like Strapi's ability.can, which throws a TypeError on a nullish action
    const can = jest.fn((action) => {
      if (action === undefined || action === null) {
        throw new TypeError(`Cannot check a nullish action: ${String(action)}`);
      }

      return true;
    });

    // eslint-disable-next-line no-sparse-arrays
    const scope = [, 'article.find'];

    await expect(strategy.verify({ ability: { can } }, { scope })).rejects.toThrow('Forbidden');
  });
});
