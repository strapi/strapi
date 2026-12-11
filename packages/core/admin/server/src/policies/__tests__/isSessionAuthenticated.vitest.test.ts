import { describe, test, expect } from 'vitest';
import isSessionAuthenticated from '../isSessionAuthenticated';

type PolicyHandler = (ctx: unknown) => void;

const handler = (isSessionAuthenticated as unknown as { handler: PolicyHandler }).handler;

describe('admin::isSessionAuthenticated', () => {
  test('lets a request made with an admin session through', () => {
    const ctx = {
      state: {
        isAuthenticated: true,
        user: { id: 1 },
        auth: { strategy: { name: 'admin' }, credentials: { id: 1 } },
        session: { id: 's1' },
      },
    };

    expect(() => handler(ctx)).not.toThrow();
  });

  test('refuses a request made with an admin API token with a 403 policy error', () => {
    const ctx = {
      state: {
        isAuthenticated: true,
        user: { id: 1 },
        auth: { strategy: { name: 'admin-token' }, credentials: { id: 7 } },
      },
    };

    expect(() => handler(ctx)).toThrow(expect.objectContaining({ name: 'PolicyError' }));
  });

  // `admin::isAuthenticatedAdmin` runs first and answers this request; this policy does not guess
  test('leaves an unauthenticated request to admin::isAuthenticatedAdmin', () => {
    expect(() => handler({ state: {} })).not.toThrow();
  });
});
