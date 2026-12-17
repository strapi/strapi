import { describe, expect, test, vi } from 'vitest';

import createMfaService from '../mfa';
import { coreStoreShim } from '../../mfa/__tests__/core-store-shim';

type Row = {
  id: number;
  password: string | null;
  /** `'passkey'`: the account's only factor is a passkey. */
  enrolled: boolean | 'passkey';
  roles: Array<{ id: number }>;
};

const build = (
  rows: Row[],
  {
    ssoLockedRoles = [] as string[],
    storedMode = undefined as string | undefined,
    requiredRoleIds = [] as number[],
    passkeysOn = false,
  } = {}
) => {
  const findMany = vi.fn(async () =>
    rows.map(({ enrolled: _, ...row }) => ({ ...row, roles: [...row.roles] }))
  );
  // The active factors and the stored role requirements, each read once per call. A passkey
  // counts only when the query asks for passkeys, which it does while they are usable.
  const factorFindMany = vi.fn(async ({ where }: any = {}) => {
    const types: string[] = where?.type?.$in ?? ['totp', 'passkey'];
    return rows
      .filter((row) =>
        row.enrolled === 'passkey' ? types.includes('passkey') : row.enrolled === true
      )
      .map((row) => ({ userId: row.id }));
  });
  const requirementFindMany = vi.fn(async () => requiredRoleIds.map((roleId) => ({ roleId })));
  const query = (uid: string) => {
    if (uid === 'admin::user') return { findMany };
    if (uid === 'admin::mfa-factor') return { findMany: factorFindMany };
    if (uid === 'admin::mfa-role-requirement') return { findMany: requirementFindMany };
    if (uid === 'strapi::core-store') return coreStoreShim(strapi);
    throw new Error(`Unexpected query uid in mock: ${uid}`);
  };
  const storeGet = vi.fn(async ({ key }: { key: string }) =>
    key === 'security-settings'
      ? { mfa: storedMode ? { mode: storedMode } : {}, passkeys: { enabled: passkeysOn } }
      : { providers: { ssoLockedRoles } }
  );

  const strapi = {
    db: { query },
    ee: { features: { isEnabled: (name: string) => name === 'sso' && ssoLockedRoles.length > 0 } },
    store: () => ({ get: storeGet }),
    config: {
      get: (key: string, fallback: unknown) =>
        key === 'admin.absoluteUrl' ? 'https://cms.example.com/admin' : fallback,
    },
    log: { warn: vi.fn(), error: vi.fn() },
    features: { future: { isEnabled: () => true } },
  };

  const service = createMfaService({
    strapi: strapi as any,
    encryption: { encrypt: (v: string) => v, decrypt: (v: string) => v } as any,
    auth: { validatePassword: vi.fn(), hashPassword: vi.fn() } as any,
  });

  return { service, findMany, storeGet };
};

const enrolled = { enrolled: true };
const notEnrolled = { enrolled: false };

/**
 * The numbers the "require two-factor authentication?" confirmation shows before a raise is
 * saved. They must agree with who `isMfaRequiredFor` would actually put on the clock, or the
 * dialog misreports exactly the blast radius it exists to show.
 */
describe('enforcementImpact', () => {
  const rows: Row[] = [
    { id: 1, password: 'hash', ...enrolled, roles: [{ id: 1 }] },
    { id: 2, password: 'hash', ...notEnrolled, roles: [{ id: 2 }] },
    { id: 3, password: 'hash', ...notEnrolled, roles: [{ id: 1 }, { id: 2 }] },
    // No local password: signs in through SSO only, so enforcement never applies.
    { id: 4, password: null, ...notEnrolled, roles: [{ id: 1 }] },
  ];

  test('off affects nobody, without reading a single user', async () => {
    const { service, findMany } = build(rows);

    await expect(service.enforcementImpact({ mode: 'off', requiredRoles: [] })).resolves.toEqual({
      affected: 0,
      enrolled: 0,
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  test('required covers every active account with a local password', async () => {
    const { service, findMany } = build(rows);

    await expect(
      service.enforcementImpact({ mode: 'required', requiredRoles: [] })
    ).resolves.toEqual({ affected: 3, enrolled: 1 });
    // Inactive accounts cannot sign in, so they are nobody's problem here.
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isActive: true } }));
  });

  test('optional covers the proposed roles, each account counted once', async () => {
    const { service } = build(rows);

    // Role 2 is held by accounts 2 and 3; account 3 also holds role 1 and must not be counted twice.
    await expect(
      service.enforcementImpact({ mode: 'optional', requiredRoles: ['2'] })
    ).resolves.toEqual({ affected: 2, enrolled: 0 });
    await expect(
      service.enforcementImpact({ mode: 'optional', requiredRoles: ['1', '2'] })
    ).resolves.toEqual({ affected: 3, enrolled: 1 });
  });

  test('an account holding an SSO-locked role is exempt, as at login', async () => {
    const { service } = build(rows, { ssoLockedRoles: ['2'] });

    // Accounts 2 and 3 hold the locked role; account 4 has no password. Only account 1 remains.
    await expect(
      service.enforcementImpact({ mode: 'required', requiredRoles: [] })
    ).resolves.toEqual({ affected: 1, enrolled: 1 });
  });

  /**
   * With Editor already required, requiring Author (no users) adds nobody: the count is of the
   * accounts the change adds, not of everyone the proposal covers.
   */
  test('reads the SSO-locked roles once, not once per user', async () => {
    const { service, storeGet } = build(rows, { ssoLockedRoles: ['2'] });

    await service.enforcementImpact({ mode: 'required', requiredRoles: [] });

    expect(storeGet.mock.calls.filter(([{ key }]) => key === 'auth')).toHaveLength(1);
  });

  test('counts only the accounts the change adds, not those already required', async () => {
    const withRequirements: Row[] = [
      { id: 1, password: 'hash', ...enrolled, roles: [{ id: 2 }] },
      { id: 2, password: 'hash', ...notEnrolled, roles: [{ id: 4 }] },
    ];
    const { service } = build(withRequirements, { storedMode: 'optional', requiredRoleIds: [2] });

    // Role 3 has no users: requiring it alongside role 2 adds nobody.
    await expect(
      service.enforcementImpact({ mode: 'optional', requiredRoles: ['2', '3'] })
    ).resolves.toEqual({ affected: 0, enrolled: 0 });
    // Role 4 adds account 2 only; account 1 was already required through role 2.
    await expect(
      service.enforcementImpact({ mode: 'optional', requiredRoles: ['2', '4'] })
    ).resolves.toEqual({ affected: 1, enrolled: 0 });
    // Everyone: account 1 is already required, so only account 2 is new.
    await expect(
      service.enforcementImpact({ mode: 'required', requiredRoles: [] })
    ).resolves.toEqual({ affected: 1, enrolled: 0 });
  });

  test('nobody is added while everyone is already required', async () => {
    const { service, findMany } = build(rows, { storedMode: 'required' });

    await expect(
      service.enforcementImpact({ mode: 'required', requiredRoles: [] })
    ).resolves.toEqual({ affected: 0, enrolled: 0 });
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('enforcementImpact with passkeys', () => {
  const rows: Row[] = [
    { id: 1, password: 'hash', enrolled: true, roles: [{ id: 1 }] },
    { id: 2, password: 'hash', enrolled: 'passkey', roles: [{ id: 1 }] },
  ];

  test('a passkey-only account counts as enrolled while passkeys are accepted', async () => {
    const { service } = build(rows, { passkeysOn: true });

    await expect(
      service.enforcementImpact({ mode: 'required', requiredRoles: [] })
    ).resolves.toEqual({ affected: 2, enrolled: 2 });
  });

  test('and as not enrolled once they are turned off: it would get a grace period', async () => {
    const { service } = build(rows, { passkeysOn: false });

    await expect(
      service.enforcementImpact({ mode: 'required', requiredRoles: [] })
    ).resolves.toEqual({ affected: 2, enrolled: 1 });
  });
});
