import { describe, test, expect, vi } from 'vitest';
import type { Core } from '@strapi/types';

import createMfaService from '../../services/mfa';
import { createMfaQuery } from '../query';
import { MFA_MODEL_UIDS } from '../models';

/**
 * With the future flag off the two-factor models are not registered, so any query against one
 * would fail. These are the service entry points that run without a two-factor route in front of
 * them: the login and session paths, the users list and the CLI, the admin bootstrap, and the
 * `admin::user` lifecycles. Each must return before touching a model.
 */
const buildFlagOffStrapi = () => {
  const query = vi.fn((uid: string) => {
    if (MFA_MODEL_UIDS.has(uid)) {
      throw new Error(`queried ${uid} with the flag off`);
    }
    // `admin::user` and `admin::session` exist in every state of the flag
    return {
      findOne: vi.fn(async () => ({ id: 1, password: 'hashed', roles: [] })),
      findMany: vi.fn(async () => []),
    };
  });
  const storeSet = vi.fn();

  const strapi = {
    features: { future: { isEnabled: vi.fn(() => false) } },
    config: { get: vi.fn((_path: string, fallback: unknown) => fallback) },
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    store: vi.fn(() => ({ get: vi.fn(async () => null), set: storeSet })),
    ee: { features: { isEnabled: vi.fn(() => false) } },
    cron: { add: vi.fn() },
    eventHub: { emit: vi.fn(async () => {}) },
    requestContext: { get: vi.fn(() => ({ state: {} })) },
    db: {
      query,
      transaction: vi.fn(async () => {
        throw new Error('opened a transaction with the flag off');
      }),
      inTransaction: () => false,
    },
  };

  return { strapi, query, storeSet };
};

const build = () => {
  const fixture = buildFlagOffStrapi();
  const service = createMfaService({
    strapi: fixture.strapi as unknown as Core.Strapi,
    encryption: { encrypt: (v: string) => v, decrypt: (v: string) => v },
    auth: { validatePassword: vi.fn(), hashPassword: vi.fn() },
  });
  return { ...fixture, service };
};

const mfaQueries = (query: ReturnType<typeof vi.fn>) =>
  query.mock.calls.map(([uid]) => uid).filter((uid) => MFA_MODEL_UIDS.has(uid));

describe('two-factor service with the future flag off', () => {
  test('the paths reachable without a two-factor route query no two-factor model', async () => {
    const { service, query } = build();
    const user = { id: 1, password: 'hashed', roles: [] };

    // The login, refresh and password-reset paths
    await expect(service.isEnrolled('1')).resolves.toBe(false);
    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'none' });
    await expect(service.claimRequestEvents('family-1')).resolves.toBeUndefined();
    await expect(service.isMfaRequiredFor(user)).resolves.toBe(false);

    // The users list and the CLI
    await expect(service.requiredForUsers([user])).resolves.toEqual([false]);
    await expect(service.summariseUsers([1, 2])).resolves.toEqual([
      { enabledAt: null, graceUntil: null, lockedAt: null, factors: { totp: false, passkeys: 0 } },
      { enabledAt: null, graceUntil: null, lockedAt: null, factors: { totp: false, passkeys: 0 } },
    ]);
    await expect(service.summariseUser(1)).resolves.toEqual({
      enabledAt: null,
      graceUntil: null,
      lockedAt: null,
      factors: { totp: false, passkeys: 0 },
    });
    await expect(service.usableFactorUserIds([1])).resolves.toEqual(new Set());

    // The `admin::user` lifecycles, should anything call them with the flag off
    await expect(service.purgeUser('1')).resolves.toBeUndefined();
    await expect(service.clearTrustedDevices('1')).resolves.toBe(0);
    await expect(service.clearGraceIfStale(user)).resolves.toBeUndefined();

    // The admin bootstrap
    await expect(service.syncFeatureState()).resolves.toBeUndefined();
    await expect(service.bootstrap()).resolves.toBeUndefined();

    expect(mfaQueries(query)).toEqual([]);
  });

  test('the bootstrap writes nothing on an install that never had the feature on', async () => {
    const { service, storeSet } = build();

    await service.bootstrap();

    expect(storeSet).not.toHaveBeenCalled();
  });

  test('a query that gets past the guards fails naming the flag, before reaching the database', () => {
    const { strapi, query } = buildFlagOffStrapi();

    expect(() => createMfaQuery(strapi as unknown as Core.Strapi)('admin::mfa-factor')).toThrow(
      /unstableAdminMfa/
    );
    expect(query).not.toHaveBeenCalled();
  });
});
