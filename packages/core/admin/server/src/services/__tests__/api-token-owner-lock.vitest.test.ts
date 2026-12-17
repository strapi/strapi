import { describe, test, expect, vi } from 'vitest';

import { authenticateAdminToken } from '../api-token';

/**
 * An admin API token acts for its owner, so an owner locked out for missing their two-factor
 * enrolment deadline is refused through their tokens too. The lock is the mfa service's to report:
 * it says false, without a query, while the feature is off.
 */
describe('authenticateAdminToken and the owner two-factor lock', () => {
  const owner = { id: 7, isActive: true, blocked: false, roles: [] };
  const tokenRow = {
    id: 3,
    kind: 'admin',
    name: 'automation',
    adminPermissions: [],
    adminUserOwner: { id: owner.id },
    expiresAt: null,
    lastUsedAt: null,
  };

  const setup = ({ locked }: { locked: boolean }) => {
    const isLocked = vi.fn(async () => locked);
    const update = vi.fn(async () => ({}));
    const generateTokenAbility = vi.fn(async () => ({ can: vi.fn() }));

    global.strapi = {
      config: { get: vi.fn(() => ({ salt: 'salt' })) },
      db: {
        query: vi.fn((uid: string) => {
          if (uid === 'admin::api-token') {
            return { findOne: vi.fn(async () => tokenRow), update };
          }
          if (uid === 'admin::user') {
            return { findOne: vi.fn(async () => owner) };
          }
          throw new Error(`Unexpected query on ${uid}`);
        }),
      },
      admin: {
        services: { mfa: { isLocked }, permission: { engine: { generateTokenAbility } } },
      },
    } as any;

    return { isLocked, update, generateTokenAbility };
  };

  test('authenticates the token of an owner who is not locked', async () => {
    const { isLocked } = setup({ locked: false });

    const result = await authenticateAdminToken('access-key');

    expect(result.authenticated).toBe(true);
    expect(isLocked).toHaveBeenCalledWith(owner.id);
  });

  test('refuses the token of a locked owner with a 401, before it is marked used', async () => {
    const { update, generateTokenAbility } = setup({ locked: true });

    const result = await authenticateAdminToken('access-key');

    expect(result).toEqual({
      authenticated: false,
      error: expect.objectContaining({
        name: 'UnauthorizedError',
        message: 'Token owner is locked',
      }),
    });
    expect(update).not.toHaveBeenCalled();
    expect(generateTokenAbility).not.toHaveBeenCalled();
  });
});
