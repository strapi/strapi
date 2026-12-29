import { describe, test, expect, vi } from 'vitest';
import type { Context } from 'koa';
import type { Core } from '@strapi/types';

import { createMfaProfile } from '../mfa-profile';
import { coreStoreShim } from '../../mfa/__tests__/core-store-shim';

type FactorRow = {
  id: number;
  type: 'totp' | 'passkey';
  secret?: string | null;
  activatedAt?: Date | null;
  createdAt?: Date | null;
};

/**
 * `describeAccount` over doubles of what it reads: the policy document (through the `core_store`
 * shim), the active factor rows, the state row, and the helpers it is handed. Every read is a spy,
 * so a test can say how often each source was read.
 */
const setup = (
  options: {
    policy?: Record<string, unknown> | null;
    factors?: FactorRow[];
    graceUntil?: Date | null;
    required?: boolean;
    recoveryCodes?: number;
    acknowledged?: boolean;
    rpConfigured?: boolean;
    stepUp?: { reauthMethods: string[]; recentLoginUntil: string | null };
  } = {}
) => {
  const storeGet = vi.fn(async ({ key }: { key: string }) =>
    key === 'security-settings' ? (options.policy ?? null) : null
  );
  const strapi = { store: vi.fn(() => ({ get: storeGet })), log: { warn: vi.fn() } } as Record<
    string,
    unknown
  >;
  const coreStoreFindMany = vi.fn(coreStoreShim(strapi).findMany);
  strapi.db = { query: vi.fn(() => ({ findMany: coreStoreFindMany })) };

  const factorFindMany = vi.fn(async () => options.factors ?? []);
  const findState = vi.fn(async () =>
    options.graceUntil ? { id: 1, userId: 7, graceUntil: options.graceUntil } : null
  );
  const deps = {
    countUnusedRecoveryCodes: vi.fn(async () => options.recoveryCodes ?? 0),
    areCodesAcknowledged: vi.fn(async () => options.acknowledged ?? false),
    isMfaRequiredFor: vi.fn(async () => options.required ?? false),
    passkeysConfigured: vi.fn(() => options.rpConfigured ?? true),
    describeStepUp: vi.fn(
      async () => options.stepUp ?? { reauthMethods: [], recentLoginUntil: null }
    ),
  };
  const profile = createMfaProfile(
    {
      strapi: strapi as unknown as Core.Strapi,
      factorQuery: (() => ({ findMany: factorFindMany })) as never,
      findState: findState as never,
    },
    deps as never
  );
  const ctx = { state: {} } as unknown as Context;
  return { profile, ctx, deps, storeGet, coreStoreFindMany, factorFindMany, findState };
};

const enabledAt = new Date('2026-01-01T00:00:00.000Z');

describe('mfa profile: GET /mfa/me', () => {
  test('describes an enrolled account and never returns a secret', async () => {
    const { profile, ctx } = setup({
      factors: [
        { id: 3, type: 'passkey', activatedAt: new Date('2026-02-01T00:00:00.000Z') },
        { id: 2, type: 'totp', secret: 'enc:top-secret-ciphertext', activatedAt: enabledAt },
      ],
      recoveryCodes: 3,
      acknowledged: true,
    });

    const data = await profile.describeAccount(ctx, { id: 7, secret: 'enc:row-secret' } as never);

    expect(data).toEqual({
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      recoveryCodesRemaining: 3,
      codesAcknowledged: true,
      required: false,
      graceUntil: null,
      trustedDevicesEnabled: true,
      passkeysEnabled: true,
      hasLocalPassword: false,
      reauthMethods: [],
      recentLoginUntil: null,
      factors: { totp: { enabledAt: enabledAt.toISOString() }, passkeys: 1, passkeysUsable: true },
    });
    expect(JSON.stringify(data)).not.toContain('secret-ciphertext');
    expect(JSON.stringify(data)).not.toContain('row-secret');
  });

  test('reads the policy, the factors and the state once each', async () => {
    const { profile, ctx, deps, coreStoreFindMany, factorFindMany, findState } = setup({
      factors: [{ id: 2, type: 'totp', secret: 'enc:x', activatedAt: enabledAt }],
      recoveryCodes: 10,
    });

    await profile.describeAccount(ctx, { id: 7, password: 'hash' } as never);

    expect(coreStoreFindMany).toHaveBeenCalledTimes(1);
    expect(factorFindMany).toHaveBeenCalledTimes(1);
    expect(factorFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 7, status: 'active' } })
    );
    expect(findState).toHaveBeenCalledTimes(1);
    expect(deps.countUnusedRecoveryCodes).toHaveBeenCalledTimes(1);
    expect(deps.areCodesAcknowledged).toHaveBeenCalledTimes(1);
    // The enforcement policy is handed over, not read again
    expect(deps.isMfaRequiredFor).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), {
      mode: 'off',
      graceDays: 7,
    });
  });

  test('reports required and the grace deadline for a required, unenrolled user', async () => {
    const graceUntil = new Date('2026-09-11T10:00:00.000Z');
    const { profile, ctx, deps } = setup({ required: true, graceUntil });

    const data = await profile.describeAccount(ctx, { id: 7 } as never);

    expect(data).toEqual({
      enabled: false,
      enabledAt: null,
      recoveryCodesRemaining: 0,
      codesAcknowledged: false,
      required: true,
      graceUntil: '2026-09-11T10:00:00.000Z',
      trustedDevicesEnabled: true,
      passkeysEnabled: true,
      hasLocalPassword: false,
      reauthMethods: [],
      recentLoginUntil: null,
      factors: { totp: null, passkeys: 0, passkeysUsable: true },
    });
    // Nothing to count on an account with no factor
    expect(deps.countUnusedRecoveryCodes).not.toHaveBeenCalled();
    expect(deps.areCodesAcknowledged).not.toHaveBeenCalled();
  });

  test('reports trustedDevicesEnabled: false when the organisation does not offer trust', async () => {
    const { profile, ctx } = setup({ policy: { trustedDevices: { enabled: false, days: 30 } } });

    const data = await profile.describeAccount(ctx, { id: 7 } as never);

    expect(data.trustedDevicesEnabled).toBe(false);
  });

  test.each([
    ['the organisation has turned passkeys off', { passkeys: { enabled: false } }, true],
    ['the deployment cannot run a ceremony', null, false],
  ])('reports passkeysEnabled: false when %s', async (_label, policy, rpConfigured) => {
    const { profile, ctx } = setup({ policy, rpConfigured });

    const data = await profile.describeAccount(ctx, { id: 7 } as never);

    expect(data.passkeysEnabled).toBe(false);
    expect(data.factors.passkeysUsable).toBe(false);
  });

  // What an account whose only factor is a passkey sees once the organisation turns passkeys off:
  // still enrolled, its passkeys counted, and nothing saying they work.
  test('reports a passkey-only account as enrolled, with its kept passkeys not usable', async () => {
    const { profile, ctx, deps } = setup({
      policy: { passkeys: { enabled: false } },
      factors: [
        { id: 4, type: 'passkey', activatedAt: enabledAt },
        { id: 3, type: 'passkey', activatedAt: enabledAt },
      ],
      recoveryCodes: 10,
    });

    const data = await profile.describeAccount(ctx, { id: 7 } as never);

    expect(data).toEqual(
      expect.objectContaining({
        enabled: true,
        passkeysEnabled: false,
        factors: { totp: null, passkeys: 2, passkeysUsable: false },
      })
    );
    // The step-up counts no usable passkey while the policy is off
    expect(deps.describeStepUp).toHaveBeenCalledWith(ctx, {
      user: expect.objectContaining({ id: 7 }),
      facts: {
        enrolled: true,
        totp: false,
        recoveryCodes: 10,
        usablePasskeys: 0,
        passkeysUsable: false,
      },
    });
  });

  test('an active app row with no secret is not reported as an app', async () => {
    const { profile, ctx } = setup({ factors: [{ id: 2, type: 'totp', secret: null }] });

    const data = await profile.describeAccount(ctx, { id: 7 } as never);

    expect(data.enabled).toBe(true);
    expect(data.factors.totp).toBeNull();
  });

  test('reports hasLocalPassword from the actor row', async () => {
    const { profile, ctx } = setup();

    await expect(
      profile.describeAccount(ctx, { id: 7, password: 'hashed' } as never)
    ).resolves.toMatchObject({ hasLocalPassword: true });
    await expect(
      profile.describeAccount(ctx, { id: 7, password: null } as never)
    ).resolves.toMatchObject({ hasLocalPassword: false });
  });

  test('reports the step-up methods and the recent-login deadline, from the row it was given', async () => {
    const { profile, ctx, deps } = setup({
      stepUp: { reauthMethods: ['recent-login'], recentLoginUntil: '2026-12-10T10:05:00.000Z' },
    });
    const user = { id: 7, password: null };

    await expect(profile.describeAccount(ctx, user as never)).resolves.toMatchObject({
      reauthMethods: ['recent-login'],
      recentLoginUntil: '2026-12-10T10:05:00.000Z',
    });
    expect(deps.describeStepUp).toHaveBeenCalledWith(ctx, {
      user,
      facts: {
        enrolled: false,
        totp: false,
        recoveryCodes: 0,
        usablePasskeys: 0,
        passkeysUsable: true,
      },
    });
  });
});
