import { describe, test, expect, beforeEach, vi } from 'vitest';
import type { Core } from '@strapi/types';
import { errors } from '@strapi/utils';
import { MFA_ERROR_CODES } from '../../../../shared/utils/mfa-error-codes';
import {
  DEFAULT_MFA_ENFORCEMENT,
  DEFAULT_TRUSTED_DEVICES,
  DEFAULT_PASSKEYS,
  SECURITY_SETTINGS_KEY,
  readMfaEnforcement,
  readTrustedDeviceSettings,
  readPasskeySettings,
  resetSecuritySettingsWarnings,
  createSecuritySettingsService,
  warnOnce,
} from '../security-settings';
import { coreStoreShim } from '../../mfa/__tests__/core-store-shim';

const buildStrapi = (stored: unknown) => {
  const get = vi.fn(async ({ key }: { key: string }) =>
    key === SECURITY_SETTINGS_KEY ? stored : null
  );
  const store = vi.fn(() => ({ get, set: vi.fn() }));
  const strapi = { store, log: { warn: vi.fn(), error: vi.fn() } } as Record<string, unknown>;
  strapi.db = { query: vi.fn(() => coreStoreShim(strapi)) };
  return {
    strapi: strapi as unknown as Core.Strapi,
    store,
    get,
  };
};

describe('security-settings: readMfaEnforcement', () => {
  beforeEach(() => {
    resetSecuritySettingsWarnings();
  });

  test('defaults to off / 7 days when nothing is stored', async () => {
    const { strapi, store } = buildStrapi(null);

    await expect(readMfaEnforcement(strapi)).resolves.toEqual(DEFAULT_MFA_ENFORCEMENT);
    expect(store).toHaveBeenCalledWith({ type: 'core', name: 'admin' });
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  test('returns the stored mode and grace period', async () => {
    const { strapi } = buildStrapi({ mfa: { mode: 'required', graceDays: 3 } });

    await expect(readMfaEnforcement(strapi)).resolves.toEqual({ mode: 'required', graceDays: 3 });
  });

  test('a stored document missing a key falls back per key', async () => {
    const { strapi } = buildStrapi({ mfa: { mode: 'off' } });

    await expect(readMfaEnforcement(strapi)).resolves.toEqual({ mode: 'off', graceDays: 7 });
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  test('a corrupt stored value is ignored with a warning, never thrown', async () => {
    const { strapi } = buildStrapi({ mfa: { mode: 'sometimes', graceDays: 'soon' } });

    await expect(readMfaEnforcement(strapi)).resolves.toEqual(DEFAULT_MFA_ENFORCEMENT);
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringMatching(/security-settings/));
  });

  test('a persistently corrupt row warns once per key per process, not on every read', async () => {
    const { strapi } = buildStrapi({ mfa: { mode: 'sometimes', graceDays: 'soon' } });

    await readMfaEnforcement(strapi);
    await readMfaEnforcement(strapi);

    expect(strapi.log.warn).toHaveBeenCalledTimes(2);
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('mfa.mode'));
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('mfa.graceDays'));
  });
});

describe('security-settings: readTrustedDeviceSettings', () => {
  beforeEach(() => {
    resetSecuritySettingsWarnings();
  });

  test('defaults to enabled / 30 days when nothing is stored', async () => {
    const { strapi } = buildStrapi(null);

    await expect(readTrustedDeviceSettings(strapi)).resolves.toEqual(DEFAULT_TRUSTED_DEVICES);
    expect(DEFAULT_TRUSTED_DEVICES).toEqual({ enabled: true, days: 30 });
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  test('returns the stored object', async () => {
    const { strapi } = buildStrapi({ trustedDevices: { enabled: false, days: 7 } });

    await expect(readTrustedDeviceSettings(strapi)).resolves.toEqual({ enabled: false, days: 7 });
  });

  test('a document with only mfa falls back to the trusted-device defaults without a warning', async () => {
    const { strapi } = buildStrapi({ mfa: { mode: 'off', graceDays: 3 } });

    await expect(readTrustedDeviceSettings(strapi)).resolves.toEqual(DEFAULT_TRUSTED_DEVICES);
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  test('falls back per key: a valid days survives a corrupt enabled', async () => {
    const { strapi } = buildStrapi({ trustedDevices: { enabled: 'yes', days: 14 } });

    await expect(readTrustedDeviceSettings(strapi)).resolves.toEqual({ enabled: true, days: 14 });
    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('trustedDevices.enabled'));
  });

  test.each([[0], [91], [7.5], ['30'], [null]])(
    'days %p is corrupt and warns once',
    async (days) => {
      const { strapi } = buildStrapi({ trustedDevices: { enabled: true, days } });

      await readTrustedDeviceSettings(strapi);
      await readTrustedDeviceSettings(strapi);

      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('trustedDevices.days'));
      await expect(readTrustedDeviceSettings(strapi)).resolves.toEqual({ enabled: true, days: 30 });
    }
  );
});

describe('security-settings: readPasskeySettings', () => {
  beforeEach(() => {
    resetSecuritySettingsWarnings();
  });

  test('defaults to enabled when nothing is stored', async () => {
    const { strapi } = buildStrapi(null);

    await expect(readPasskeySettings(strapi)).resolves.toEqual(DEFAULT_PASSKEYS);
    expect(DEFAULT_PASSKEYS).toEqual({ enabled: true });
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  test('returns the stored object', async () => {
    const { strapi } = buildStrapi({ passkeys: { enabled: false } });

    await expect(readPasskeySettings(strapi)).resolves.toEqual({ enabled: false });
  });

  test('a document with only the other two objects falls back without a warning', async () => {
    const { strapi } = buildStrapi({
      mfa: { mode: 'off', graceDays: 3 },
      trustedDevices: { enabled: true, days: 30 },
    });

    await expect(readPasskeySettings(strapi)).resolves.toEqual(DEFAULT_PASSKEYS);
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  test.each([['yes'], [1], [null], [{}]])(
    'enabled %p is corrupt and warns once',
    async (enabled) => {
      const { strapi } = buildStrapi({ passkeys: { enabled } });

      await readPasskeySettings(strapi);
      await readPasskeySettings(strapi);

      // The fallback is the default, not "off": a corrupt value is not a decision to turn a
      // security feature off.
      await expect(readPasskeySettings(strapi)).resolves.toEqual({ enabled: true });
      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('passkeys.enabled'));
    }
  );
});

describe('security-settings: warnOnce', () => {
  beforeEach(() => {
    resetSecuritySettingsWarnings();
  });

  test('a level of "error" logs through strapi.log.error, not strapi.log.warn, and still deduplicates', async () => {
    const { strapi } = buildStrapi(null);

    warnOnce(strapi, 'webauthn.rp', 'webauthn.rp is misconfigured', 'error');
    warnOnce(strapi, 'webauthn.rp', 'webauthn.rp is misconfigured', 'error');

    expect(strapi.log.error).toHaveBeenCalledTimes(1);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('webauthn.rp'));
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });
});

describe('security-settings: service', () => {
  type RoleRow = { id: number; mfaRequired: boolean | null };

  const setup = (
    options: {
      stored?: unknown;
      actor?: Record<string, unknown>;
      enrolled?: boolean;
      exempt?: boolean;
      transactionFails?: 'open' | 'commit';
      /** `false` stands in for a deployment with no `ENCRYPTION_KEY`. */
      canEncrypt?: boolean;
      /**
       * Runs after the transaction opens and before its body, so a test can stand in for a
       * concurrent save committing between the read at the top of `updateSettings` and its write.
       */
      onTransaction?: (setStored: (value: unknown) => void) => void;
    } = {}
  ) => {
    const roles: RoleRow[] = [
      { id: 1, mfaRequired: null },
      { id: 2, mfaRequired: true },
      { id: 3, mfaRequired: false },
    ];
    const users: Array<{
      id: number;
      email: string;
      password: string | null;
      roles: Array<{ id: number }>;
      mfaGraceUntil: Date | null;
      mfaLockedAt: Date | null;
    }> = [
      {
        id: 7,
        email: 'admin@example.com',
        password: 'hashed',
        roles: [{ id: 1 }],
        mfaGraceUntil: null,
        mfaLockedAt: null,
      },
      {
        id: 8,
        email: 'graced@example.com',
        password: 'hashed',
        roles: [],
        mfaGraceUntil: new Date(),
        mfaLockedAt: null,
      },
      {
        id: 9,
        email: 'locked@example.com',
        password: 'hashed',
        roles: [],
        mfaGraceUntil: new Date(0),
        mfaLockedAt: new Date(),
      },
    ];
    let stored: unknown = options.stored ?? null;
    const storeGet = vi.fn(async () => {
      lockOrder.push('read');
      return stored;
    });
    const storeSet = vi.fn(async ({ value }: { value: unknown }) => {
      stored = value;
    });
    const emit = vi.fn();
    const clearAllTrustedDevices = vi.fn(() => Promise.resolve(0));
    const clearAllPasskeys = vi.fn(() => Promise.resolve(0));
    // Stands in for the controller's `mfa.consumeStepUp(ctx, 'security-settings.downgrade')`:
    // a request carries a usable token or it does not, whoever the caller is
    let hasToken = false;
    const consumeStepUp = vi.fn(async () => {
      if (!hasToken) {
        throw new errors.ValidationError('This action needs a step-up re-authentication', {
          code: MFA_ERROR_CODES.REAUTH_REQUIRED,
        });
      }
    });
    // `transactionFails` gives this double failure semantics instead of rollback semantics: a
    // callback that never runs cannot call anything ('open'), and a callback whose transaction
    // fails on commit has already called everything inside it ('commit'). That lets a test pin a
    // call to inside the transaction's scope without needing real rollback state to observe.
    // The FOR UPDATE that serialises saves. `locked` lets a test see it happened inside the
    // transaction, before the re-read.
    const lockOrder: string[] = [];
    const lockChain: Record<string, unknown> = {};
    for (const step of ['select', 'where', 'first', 'transacting', 'forUpdate']) {
      lockChain[step] = vi.fn(() => lockChain);
    }
    lockChain.execute = vi.fn(async () => {
      lockOrder.push('lock');
      return { id: 1 };
    });
    const queryBuilder = vi.fn(() => lockChain);
    const transaction = vi.fn(async (run: (args: { trx: unknown }) => Promise<unknown>) => {
      if (options.transactionFails === 'open') throw new Error('could not open transaction');
      options.onTransaction?.((value: unknown) => {
        stored = value;
      });
      const result = await run({ trx: {} });
      if (options.transactionFails === 'commit') throw new Error('commit failed');
      return result;
    });

    // `mfaRequired` on a role and `mfaGraceUntil`/`mfaLockedAt` on a user are this fixture's
    // own bookkeeping: the service reads and writes them through `admin::mfa-role-requirement`
    // and `admin::mfa-user-state`, whose doubles below project these arrays.
    const roleQuery = {
      findMany: vi.fn(async ({ where }: any) => {
        if (where?.id?.$in)
          return roles
            .filter((r) => where.id.$in.map(String).includes(String(r.id)))
            .map((r) => ({ id: r.id }));
        return roles.map((r) => ({ id: r.id }));
      }),
    };
    // One row per required role
    const requirementQuery = {
      findMany: vi.fn(async () =>
        roles.filter((r) => r.mfaRequired === true).map((r) => ({ roleId: r.id }))
      ),
      deleteMany: vi.fn(async ({ where }: any) => {
        let count = 0;
        for (const role of roles) {
          if (role.mfaRequired !== true) continue;
          if (where?.roleId?.$notIn?.map(String).includes(String(role.id))) continue;
          role.mfaRequired = false;
          count += 1;
        }
        return { count };
      }),
      createMany: vi.fn(async ({ data }: any) => {
        for (const { roleId } of data) {
          const role = roles.find((r) => String(r.id) === String(roleId));
          if (!role) throw new Error(`foreign key: no role ${roleId}`);
          if (role.mfaRequired === true) throw new Error(`unique: role ${roleId}`);
          role.mfaRequired = true;
        }
        return { count: data.length };
      }),
    };
    const userQuery = {
      findOne: vi.fn(async ({ where }: any) => {
        const row = users.find((u) => String(u.id) === String(where.id));
        return row ? { ...row, ...options.actor } : null;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        users
          .filter((user) => where.id.$in.map(String).includes(String(user.id)))
          .map((user) => ({ id: user.id, roles: user.roles.map((role) => ({ ...role })) }))
      ),
    };
    // One row per user with any enforcement stamp
    const matchesState = (user: (typeof users)[number], where: any) => {
      if (where.userId?.$in && !where.userId.$in.map(String).includes(String(user.id)))
        return false;
      if (where.lockedAt === null && user.mfaLockedAt !== null) return false;
      if (where.graceUntil?.$notNull && user.mfaGraceUntil === null) return false;
      return true;
    };
    const stateQuery = {
      findMany: vi.fn(async ({ where }: any) =>
        users.filter((user) => matchesState(user, where)).map((user) => ({ userId: user.id }))
      ),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const user of users) {
          if (!matchesState(user, where)) continue;
          if ('graceUntil' in data) user.mfaGraceUntil = data.graceUntil;
          if ('lockedAt' in data) user.mfaLockedAt = data.lockedAt;
          count += 1;
        }
        return { count };
      }),
    };

    const strapi = {
      store: vi.fn(() => ({ get: storeGet, set: storeSet })),
      log: { warn: vi.fn(), error: vi.fn() },
      eventHub: { emit },
      db: {
        transaction,
        queryBuilder,
        query: vi.fn((uid: string) => {
          if (uid === 'admin::role') return roleQuery;
          if (uid === 'admin::user') return userQuery;
          if (uid === 'admin::mfa-role-requirement') return requirementQuery;
          if (uid === 'admin::mfa-user-state') return stateQuery;
          if (uid === 'strapi::core-store') return coreStoreShim(strapi);
          throw new Error(`unexpected uid ${uid}`);
        }),
      },
      service: vi.fn((uid: string) => {
        if (uid === 'admin::mfa') {
          return {
            isExemptFromMfa: vi.fn(() => Promise.resolve(options.exempt ?? false)),
            isEnrolled: vi.fn(() => Promise.resolve(options.enrolled ?? false)),
            canEncryptSecrets: vi.fn(() => options.canEncrypt ?? true),
            clearAllTrustedDevices,
            clearAllPasskeys,
          };
        }
        throw new Error(`unexpected service ${uid}`);
      }),
      features: { future: { isEnabled: vi.fn(() => true) } },
    } as unknown as Core.Strapi;

    const real = createSecuritySettingsService({ strapi });
    /** `updateSettings` as the controller calls it, with or without a step-up token. */
    const service = {
      ...real,
      updateSettings(
        input: Parameters<typeof real.updateSettings>[0],
        caller: { id: number },
        { withToken = false }: { withToken?: boolean } = {}
      ) {
        hasToken = withToken;
        return real.updateSettings(input, caller, { consumeStepUp });
      },
    };
    return {
      service,
      roles,
      users,
      roleQuery,
      requirementQuery,
      storeSet,
      emit,
      consumeStepUp,
      clearAllTrustedDevices,
      clearAllPasskeys,
      transaction,
      queryBuilder,
      lockChain,
      lockOrder,
    };
  };

  const actor = { id: 7 };

  test('getSettings merges the stored document, defaults and the flagged roles', async () => {
    const { service } = setup({ stored: { mfa: { mode: 'required' } } });
    await expect(service.getSettings()).resolves.toEqual({
      mfa: { mode: 'required', graceDays: 7, requiredRoles: ['2'] },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: true },
    });
  });

  test('nothing stored reads as off, with the role flags kept as they are', async () => {
    const { service } = setup();
    await expect(service.getSettings()).resolves.toMatchObject({
      mfa: { mode: 'off', graceDays: 7, requiredRoles: ['2'] },
    });
  });

  // `optional` with no role flagged requires nobody, so it is never presented as a configured
  // state with nothing selected. Installs that stored the old `optional` default read the same.
  test('a stored optional with no role flagged reads as off', async () => {
    const { service, roles } = setup({ stored: { mfa: { mode: 'optional', graceDays: 5 } } });
    roles[1].mfaRequired = false;

    await expect(service.getSettings()).resolves.toMatchObject({
      mfa: { mode: 'off', graceDays: 5, requiredRoles: [] },
    });
  });

  test('saving off over a stored optional with no role flagged needs no step-up', async () => {
    const { service, roles, storeSet } = setup({ stored: { mfa: { mode: 'optional' } } });
    roles[1].mfaRequired = false;

    await expect(
      service.updateSettings({ mfa: { mode: 'off', graceDays: 7, requiredRoles: [] } }, actor)
    ).resolves.toMatchObject({ mfa: { mode: 'off', requiredRoles: [] } });
    expect(storeSet).toHaveBeenCalled();
  });

  // Under `off` the flags are kept but enforce nothing, so replacing them on the way back up
  // relaxes nothing: it is a raise, with no credentials asked for.
  test('dropping a flag kept under off while raising to optional is not a downgrade', async () => {
    const { service, roles } = setup({ stored: { mfa: { mode: 'off' } }, enrolled: true });

    await expect(
      service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['3'] } },
        actor
      )
    ).resolves.toMatchObject({ mfa: { mode: 'optional', requiredRoles: ['3'] } });
    expect(roles.map((r) => [r.id, r.mfaRequired])).toEqual([
      [1, null],
      [2, false],
      [3, true],
    ]);
  });

  test('turning a held role flag kept under off back on is refused unless the caller is enrolled', async () => {
    const { service, roles, storeSet } = setup({ stored: { mfa: { mode: 'off' } } });
    roles[0].mfaRequired = true;

    await expect(
      service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['1'] } },
        actor
      )
    ).rejects.toThrow(/Enrol in two-factor/);
    expect(storeSet).not.toHaveBeenCalled();
  });

  test('a held role flag saved while the mode stays off requires nobody, so the guard lets it through', async () => {
    const { service } = setup({ stored: { mfa: { mode: 'off' } } });

    await expect(
      service.updateSettings({ mfa: { mode: 'off', graceDays: 7, requiredRoles: ['1'] } }, actor)
    ).resolves.toMatchObject({ mfa: { mode: 'off', requiredRoles: ['1'] } });
  });

  test('raising to required is refused unless the caller is enrolled', async () => {
    const { service, storeSet } = setup();
    await expect(
      service.updateSettings(
        { mfa: { mode: 'required', graceDays: 7, requiredRoles: ['2'] } },
        actor
      )
    ).rejects.toThrow('Enrol in two-factor authentication before requiring it for others');
    expect(storeSet).not.toHaveBeenCalled();
  });

  // The downgrade decision is made against a read taken before the write transaction opens, so
  // it is not serialised against a concurrent save. From `off`, raising to `required` needs no
  // credentials -- and a concurrent save to `optional` reads the same `off`, so it looks like a
  // raise and needs none either. Whichever commits second lowers the mode below what the other
  // just set, unchallenged. The write re-evaluates against the document as it stands and refuses.
  test('a save that becomes a downgrade mid-flight is refused rather than committed unchallenged', async () => {
    const { service, storeSet } = setup({
      stored: { mfa: { mode: 'off' } },
      // A concurrent save raises the mode to `required` after this request read `off` and before
      // it writes.
      onTransaction: (setStored) => setStored({ mfa: { mode: 'required', graceDays: 7 } }),
    });

    // `requiredRoles: ['2']` keeps the flagged role in place, so nothing is removed and the
    // only change is the mode: off -> optional, a raise at read time and a drop at write time.
    await expect(
      service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2'] } },
        actor
      )
    ).rejects.toThrow(/changed while this save was in flight/i);

    expect(storeSet).not.toHaveBeenCalled();
  });

  test('a save that is still a raise at write time commits without a step-up', async () => {
    const { service, storeSet } = setup({ stored: { mfa: { mode: 'off' } }, enrolled: true });

    await service.updateSettings(
      { mfa: { mode: 'required', graceDays: 7, requiredRoles: ['2'] } },
      actor
    );

    expect(storeSet).toHaveBeenCalled();
  });

  test('adding a role the caller holds is refused unless enrolled; adding one they do not hold is fine', async () => {
    const held = setup();
    await expect(
      held.service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['1', '2'] } },
        actor
      )
    ).rejects.toThrow(/Enrol in two-factor/);

    const notHeld = setup();
    await expect(
      notHeld.service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2', '3'] } },
        actor
      )
    ).resolves.toEqual({
      mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2', '3'] },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: true },
    });
  });

  test('an exempt (SSO-only) caller passes the guard', async () => {
    const { service } = setup({ exempt: true });
    await expect(
      service.updateSettings({ mfa: { mode: 'required', graceDays: 7, requiredRoles: [] } }, actor)
    ).resolves.toMatchObject({ mfa: { mode: 'required' } });
  });

  // The all-SSO dead end is gone: an SSO-only administrator steps up with a recent login, so a
  // downgrade costs them a token like anyone else, and nothing more
  test('an exempt (SSO-only) caller relaxes enforcement with a step-up like anyone else', async () => {
    const { service, storeSet, consumeStepUp } = setup({
      stored: { mfa: { mode: 'required' } },
      exempt: true,
      actor: { password: null },
    });
    const body = { mfa: { mode: 'optional' as const, graceDays: 7, requiredRoles: ['2'] } };

    await expect(service.updateSettings(body, actor)).rejects.toMatchObject({
      details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED },
    });
    expect(storeSet).not.toHaveBeenCalled();

    await expect(service.updateSettings(body, actor, { withToken: true })).resolves.toMatchObject({
      mfa: { mode: 'optional' },
    });
    expect(consumeStepUp).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['required', { mode: 'required', graceDays: 7, requiredRoles: [] }],
    ['a newly flagged role', { mode: 'optional', graceDays: 7, requiredRoles: ['1'] }],
  ])(
    'without an encryption key, raising to %s is refused and nothing is written',
    async (_, mfa) => {
      // Nobody could enrol, so the raise would only start clocks towards locks.
      const { service, storeSet } = setup({ enrolled: true, canEncrypt: false });

      await expect(service.updateSettings({ mfa } as never, actor)).rejects.toMatchObject({
        details: { code: MFA_ERROR_CODES.NO_ENCRYPTION_KEY },
      });
      expect(storeSet).not.toHaveBeenCalled();
    }
  );

  test('without an encryption key, lowering or leaving enforcement alone still saves', async () => {
    const { service, storeSet } = setup({
      stored: { mfa: { mode: 'required' } },
      enrolled: true,
      canEncrypt: false,
    });

    await service.updateSettings({ mfa: { mode: 'off', graceDays: 7, requiredRoles: [] } }, actor, {
      withToken: true,
    });

    expect(storeSet).toHaveBeenCalled();
  });

  test('a save locks the Super Admin role row before re-reading, so concurrent saves serialise', async () => {
    const { service, queryBuilder, lockChain, lockOrder } = setup({ enrolled: true });

    await service.updateSettings(
      { mfa: { mode: 'required', graceDays: 7, requiredRoles: [] } },
      actor
    );

    expect(queryBuilder).toHaveBeenCalledWith('admin::role');
    expect(lockChain.forUpdate).toHaveBeenCalled();
    expect(lockChain.where).toHaveBeenCalledWith({ code: 'strapi-super-admin' });
    // The read at the top happens unlocked; the re-read that decides happens after the lock.
    const lockAt = lockOrder.indexOf('lock');
    expect(lockAt).toBeGreaterThan(0);
    expect(lockOrder.slice(lockAt + 1)).toContain('read');
  });

  test('an enrolled caller raises to required and the store and role flags are written together', async () => {
    const { service, roles, storeSet, transaction, emit } = setup({
      stored: { mfa: { mode: 'optional' } },
      enrolled: true,
    });

    const result = await service.updateSettings(
      { mfa: { mode: 'required', graceDays: 5, requiredRoles: ['1'] } },
      actor
    );

    expect(result).toEqual({
      mfa: { mode: 'required', graceDays: 5, requiredRoles: ['1'] },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: true },
    });
    expect(storeSet).toHaveBeenCalledWith({
      key: 'security-settings',
      value: {
        mfa: { mode: 'required', graceDays: 5 },
        trustedDevices: { enabled: true, days: 30 },
        passkeys: { enabled: true },
      },
    });
    expect(roles.map((r) => [r.id, r.mfaRequired])).toEqual([
      [1, true],
      [2, false],
      [3, false],
    ]);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('admin.security-settings.update', {
      previous: {
        mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2'] },
        trustedDevices: { enabled: true, days: 30 },
        passkeys: { enabled: true },
      },
      next: result,
    });
  });

  test('lowering the mode spends a step-up, and nothing is written without one', async () => {
    const { service, storeSet, consumeStepUp } = setup({
      stored: { mfa: { mode: 'required' } },
      enrolled: true,
    });
    const body = { mfa: { mode: 'optional' as const, graceDays: 7, requiredRoles: ['2'] } };

    await expect(service.updateSettings(body, actor)).rejects.toMatchObject({
      details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED },
    });
    expect(storeSet).not.toHaveBeenCalled();

    await expect(service.updateSettings(body, actor, { withToken: true })).resolves.toMatchObject({
      mfa: { mode: 'optional' },
    });
    expect(consumeStepUp).toHaveBeenCalledTimes(2);
  });

  test('a raise refused for a reason of its own spends no step-up', async () => {
    const { service, consumeStepUp } = setup();

    await expect(
      service.updateSettings(
        { mfa: { mode: 'required', graceDays: 7, requiredRoles: ['2'] } },
        actor,
        { withToken: true }
      )
    ).rejects.toThrow(/Enrol in two-factor/);
    expect(consumeStepUp).not.toHaveBeenCalled();
  });

  test('removing a required role is a downgrade too', async () => {
    const { service } = setup({ stored: { mfa: { mode: 'optional' } }, enrolled: true });
    await expect(
      service.updateSettings({ mfa: { mode: 'optional', graceDays: 7, requiredRoles: [] } }, actor)
    ).rejects.toMatchObject({ details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED } });
  });

  test('dropping every required role while the mode stays required needs no step-up', async () => {
    const { service } = setup({ stored: { mfa: { mode: 'required' } }, enrolled: true });
    await expect(
      service.updateSettings({ mfa: { mode: 'required', graceDays: 7, requiredRoles: [] } }, actor)
    ).resolves.toEqual({
      mfa: { mode: 'required', graceDays: 7, requiredRoles: [] },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: true },
    });
  });

  test('the same role drop is a real downgrade once the mode itself drops to optional', async () => {
    const { service, storeSet } = setup({ stored: { mfa: { mode: 'required' } }, enrolled: true });
    await expect(
      service.updateSettings({ mfa: { mode: 'optional', graceDays: 7, requiredRoles: [] } }, actor)
    ).rejects.toMatchObject({ details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED } });
    expect(storeSet).not.toHaveBeenCalled();
  });

  test('increasing graceDays is a downgrade: it spends a step-up', async () => {
    const { service, storeSet, consumeStepUp } = setup({
      stored: { mfa: { mode: 'optional', graceDays: 7 } },
      enrolled: true,
    });
    const body = { mfa: { mode: 'optional' as const, graceDays: 14, requiredRoles: ['2'] } };
    await expect(service.updateSettings(body, actor)).rejects.toMatchObject({
      details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED },
    });
    expect(storeSet).not.toHaveBeenCalled();
    await expect(service.updateSettings(body, actor, { withToken: true })).resolves.toMatchObject({
      mfa: { graceDays: 14 },
    });
    expect(consumeStepUp).toHaveBeenCalled();
  });

  test('decreasing or keeping graceDays is not a downgrade', async () => {
    const { service } = setup({
      stored: { mfa: { mode: 'optional', graceDays: 7 } },
      enrolled: true,
    });
    await expect(
      service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 3, requiredRoles: ['2'] } },
        actor
      )
    ).resolves.toMatchObject({ mfa: { graceDays: 3 } });
    await expect(
      service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 3, requiredRoles: ['2'] } },
        actor
      )
    ).resolves.toMatchObject({ mfa: { graceDays: 3 } });
  });

  test('leaving off clears pending grace stamps but not locks', async () => {
    const { service, users } = setup({ stored: { mfa: { mode: 'off' } }, enrolled: true });

    await service.updateSettings(
      { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2'] } },
      actor
    );

    expect(users.find((u) => u.id === 8)!.mfaGraceUntil).toBeNull();
    expect(users.find((u) => u.id === 9)!.mfaLockedAt).not.toBeNull();
    expect(users.find((u) => u.id === 9)!.mfaGraceUntil).toEqual(new Date(0));
  });

  test('optional → required restarts only the stale stamps of the newly required', async () => {
    // User 8 holds no enforced role, so its stamp is left from an earlier requirement and would
    // lock it at once. A holder of the enforced role 2 is mid-window, and keeps its deadline.
    const { service, users } = setup({ stored: { mfa: { mode: 'optional' } }, enrolled: true });
    const running = new Date(Date.now() + 86_400_000);
    users.push({
      id: 10,
      email: 'running@example.com',
      password: 'hashed',
      roles: [{ id: 2 }],
      mfaGraceUntil: running,
      mfaLockedAt: null,
    });

    await service.updateSettings(
      { mfa: { mode: 'required', graceDays: 7, requiredRoles: ['2'] } },
      actor
    );

    expect(users.find((u) => u.id === 8)!.mfaGraceUntil).toBeNull();
    expect(users.find((u) => u.id === 10)!.mfaGraceUntil).toEqual(running);
    expect(users.find((u) => u.id === 9)!.mfaLockedAt).not.toBeNull();
  });

  test('flagging another role under optional restarts its holders stale stamps only', async () => {
    const { service, users } = setup({ stored: { mfa: { mode: 'optional' } }, enrolled: true });
    const stale = new Date(0);
    const running = new Date(Date.now() + 86_400_000);
    users.push(
      // Moved out of role 2 and into role 3 long ago: its stamp is from role 2.
      {
        id: 10,
        email: 'moved@example.com',
        password: 'hashed',
        roles: [{ id: 3 }],
        mfaGraceUntil: stale,
        mfaLockedAt: null,
      },
      // Holds both: already required through role 2, so its window keeps running.
      {
        id: 11,
        email: 'both@example.com',
        password: 'hashed',
        roles: [{ id: 2 }, { id: 3 }],
        mfaGraceUntil: running,
        mfaLockedAt: null,
      }
    );

    await service.updateSettings(
      { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2', '3'] } },
      actor
    );

    expect(users.find((u) => u.id === 10)!.mfaGraceUntil).toBeNull();
    expect(users.find((u) => u.id === 11)!.mfaGraceUntil).toEqual(running);
    // User 8 holds neither added role, so this save does not concern it.
    expect(users.find((u) => u.id === 8)!.mfaGraceUntil).not.toBeNull();
  });

  test('off → off clears nothing', async () => {
    const { service, users } = setup({ stored: { mfa: { mode: 'off' } }, enrolled: true });
    await service.updateSettings(
      { mfa: { mode: 'off', graceDays: 7, requiredRoles: ['2'] } },
      actor
    );
    expect(users.find((u) => u.id === 8)!.mfaGraceUntil).not.toBeNull();
  });

  test('an unknown role id is rejected before anything is written', async () => {
    const { service, storeSet } = setup({ enrolled: true });
    await expect(
      service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2', '42'] } },
        actor
      )
    ).rejects.toThrow(/unknown role/i);
    expect(storeSet).not.toHaveBeenCalled();
  });

  test('duplicate role ids in requiredRoles are de-duplicated', async () => {
    const { service } = setup();
    await expect(
      service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2', '2'] } },
        actor
      )
    ).resolves.toEqual({
      mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2'] },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: true },
    });
  });

  test('a body with only trustedDevices leaves mfa and the role flags untouched', async () => {
    const { service, roles, requirementQuery, storeSet } = setup({
      stored: { mfa: { mode: 'required', graceDays: 3 } },
      enrolled: true,
    });

    await expect(
      service.updateSettings({ trustedDevices: { enabled: true, days: 7 } }, actor)
    ).resolves.toEqual({
      mfa: { mode: 'required', graceDays: 3, requiredRoles: ['2'] },
      trustedDevices: { enabled: true, days: 7 },
      passkeys: { enabled: true },
    });

    expect(roles.find((r) => r.id === 2)!.mfaRequired).toBe(true);
    expect(roles.find((r) => r.id === 3)!.mfaRequired).toBe(false);
    // The role flags being unchanged above is consistent with either "left alone" or "rewritten
    // to the same values" -- this is the assertion that actually distinguishes them.
    expect(requirementQuery.deleteMany).not.toHaveBeenCalled();
    expect(requirementQuery.createMany).not.toHaveBeenCalled();
    expect(storeSet).toHaveBeenCalledWith({
      key: SECURITY_SETTINGS_KEY,
      value: {
        mfa: { mode: 'required', graceDays: 3 },
        trustedDevices: { enabled: true, days: 7 },
        passkeys: { enabled: true },
      },
    });
  });

  test('a body with only mfa keeps the stored trustedDevices', async () => {
    const { service } = setup({
      stored: {
        mfa: { mode: 'optional', graceDays: 7 },
        trustedDevices: { enabled: false, days: 14 },
      },
    });

    await expect(
      service.updateSettings(
        { mfa: { mode: 'optional', graceDays: 5, requiredRoles: ['2'] } },
        actor
      )
    ).resolves.toMatchObject({
      mfa: { graceDays: 5 },
      trustedDevices: { enabled: false, days: 14 },
    });
  });

  test('a body with none of the three objects is rejected before anything is read or written', async () => {
    const { service, storeSet } = setup();

    await expect(service.updateSettings({}, actor)).rejects.toThrow(
      /mfa, trustedDevices or passkeys/
    );
    expect(storeSet).not.toHaveBeenCalled();
  });

  test('enabling trusted devices is a downgrade: it spends a step-up', async () => {
    const { service, storeSet, consumeStepUp } = setup({
      stored: { trustedDevices: { enabled: false, days: 30 } },
    });
    const body = { trustedDevices: { enabled: true, days: 30 } };

    await expect(service.updateSettings(body, actor)).rejects.toMatchObject({
      details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED },
    });
    expect(storeSet).not.toHaveBeenCalled();
    await expect(service.updateSettings(body, actor, { withToken: true })).resolves.toMatchObject({
      trustedDevices: { enabled: true },
    });
    expect(consumeStepUp).toHaveBeenCalledTimes(2);
  });

  test('raising days while enabled is a downgrade; raising them while disabled is not', async () => {
    const enabled = setup({ stored: { trustedDevices: { enabled: true, days: 30 } } });
    await expect(
      enabled.service.updateSettings({ trustedDevices: { enabled: true, days: 60 } }, actor)
    ).rejects.toMatchObject({ details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED } });
    await expect(
      enabled.service.updateSettings({ trustedDevices: { enabled: true, days: 60 } }, actor, {
        withToken: true,
      })
    ).resolves.toMatchObject({ trustedDevices: { days: 60 } });

    const disabled = setup({ stored: { trustedDevices: { enabled: false, days: 30 } } });
    await expect(
      disabled.service.updateSettings({ trustedDevices: { enabled: false, days: 60 } }, actor)
    ).resolves.toMatchObject({ trustedDevices: { enabled: false, days: 60 } });
    expect(disabled.consumeStepUp).not.toHaveBeenCalled();
  });

  test('lowering days or disabling is not a downgrade', async () => {
    const { service, consumeStepUp } = setup({
      stored: { trustedDevices: { enabled: true, days: 30 } },
      enrolled: true,
    });

    await expect(
      service.updateSettings({ trustedDevices: { enabled: true, days: 7 } }, actor)
    ).resolves.toMatchObject({ trustedDevices: { days: 7 } });
    await expect(
      service.updateSettings({ trustedDevices: { enabled: false, days: 7 } }, actor)
    ).resolves.toMatchObject({ trustedDevices: { enabled: false } });
    expect(consumeStepUp).not.toHaveBeenCalled();
  });

  test('the update event carries both objects in previous and next', async () => {
    const { service, emit } = setup();

    await service.updateSettings({ trustedDevices: { enabled: true, days: 7 } }, actor);

    expect(emit).toHaveBeenCalledWith('admin.security-settings.update', {
      previous: expect.objectContaining({ trustedDevices: { enabled: true, days: 30 } }),
      next: expect.objectContaining({ trustedDevices: { enabled: true, days: 7 } }),
    });
  });

  test('turning trusted devices off empties the table inside the write; nothing else touches it', async () => {
    const on = setup({ stored: { trustedDevices: { enabled: true, days: 30 } } });
    await on.service.updateSettings({ trustedDevices: { enabled: false, days: 30 } }, actor);
    expect(on.clearAllTrustedDevices).toHaveBeenCalledTimes(1);
    expect(on.transaction).toHaveBeenCalledTimes(1);

    const lower = setup({ stored: { trustedDevices: { enabled: true, days: 30 } } });
    await lower.service.updateSettings({ trustedDevices: { enabled: true, days: 7 } }, actor);
    expect(lower.clearAllTrustedDevices).not.toHaveBeenCalled();

    const alreadyOff = setup({ stored: { trustedDevices: { enabled: false, days: 30 } } });
    await alreadyOff.service.updateSettings({ trustedDevices: { enabled: false, days: 7 } }, actor);
    expect(alreadyOff.clearAllTrustedDevices).not.toHaveBeenCalled();

    const mfaOnly = setup({ stored: { trustedDevices: { enabled: true, days: 30 } } });
    await mfaOnly.service.updateSettings(
      { mfa: { mode: 'optional', graceDays: 7, requiredRoles: ['2'] } },
      actor
    );
    expect(mfaOnly.clearAllTrustedDevices).not.toHaveBeenCalled();
  });

  // `updateSettings` opens a transaction on every call, so `expect(transaction).toHaveBeenCalled()`
  // is true whether a clear sits inside it, before it, or after it -- it proves nothing about
  // membership. These two pin the trusted-device clear to the transaction's scope: a callback that
  // never runs cannot have called it ('open'), and a callback whose transaction fails on commit has
  // already called it ('commit').
  test('no trusted device is cleared when the transaction cannot even be opened', async () => {
    const { service, clearAllTrustedDevices } = setup({
      stored: { trustedDevices: { enabled: true, days: 30 } },
      transactionFails: 'open',
    });

    await expect(
      service.updateSettings({ trustedDevices: { enabled: false, days: 30 } }, actor)
    ).rejects.toThrow('could not open transaction');
    expect(clearAllTrustedDevices).not.toHaveBeenCalled();
  });

  test('the trusted-device clear runs before the transaction resolves, not after it', async () => {
    const { service, clearAllTrustedDevices } = setup({
      stored: { trustedDevices: { enabled: true, days: 30 } },
      transactionFails: 'commit',
    });

    await expect(
      service.updateSettings({ trustedDevices: { enabled: false, days: 30 } }, actor)
    ).rejects.toThrow('commit failed');
    expect(clearAllTrustedDevices).toHaveBeenCalledTimes(1);
  });

  test('turning passkeys off keeps every passkey: they stop being accepted, nothing is deleted', async () => {
    const { service, clearAllPasskeys, storeSet } = setup({
      stored: { passkeys: { enabled: true } },
    });

    await service.updateSettings({ passkeys: { enabled: false } }, actor, { withToken: true });

    expect(clearAllPasskeys).not.toHaveBeenCalled();
    expect(storeSet).toHaveBeenCalledWith(
      expect.objectContaining({ value: expect.objectContaining({ passkeys: { enabled: false } }) })
    );
  });

  test('a body with only passkeys leaves mfa, the role flags and trustedDevices untouched', async () => {
    const { service, roles, requirementQuery, storeSet } = setup({
      stored: {
        mfa: { mode: 'required', graceDays: 3 },
        trustedDevices: { enabled: false, days: 14 },
      },
      enrolled: true,
    });

    await expect(service.updateSettings({ passkeys: { enabled: true } }, actor)).resolves.toEqual({
      mfa: { mode: 'required', graceDays: 3, requiredRoles: ['2'] },
      trustedDevices: { enabled: false, days: 14 },
      passkeys: { enabled: true },
    });

    expect(roles.find((r) => r.id === 2)!.mfaRequired).toBe(true);
    // Distinguishes "left alone" from "rewritten to the same values".
    expect(requirementQuery.deleteMany).not.toHaveBeenCalled();
    expect(requirementQuery.createMany).not.toHaveBeenCalled();
    expect(storeSet).toHaveBeenCalledWith({
      key: SECURITY_SETTINGS_KEY,
      value: {
        mfa: { mode: 'required', graceDays: 3 },
        trustedDevices: { enabled: false, days: 14 },
        passkeys: { enabled: true },
      },
    });
  });

  test('turning passkeys ON needs no step-up: it strengthens the second factor', async () => {
    const { service, storeSet } = setup({ stored: { passkeys: { enabled: false } } });

    await expect(
      service.updateSettings({ passkeys: { enabled: true } }, actor)
    ).resolves.toMatchObject({ passkeys: { enabled: true } });
    expect(storeSet).toHaveBeenCalled();
  });

  test('turning passkeys OFF spends a step-up', async () => {
    const { service, storeSet, consumeStepUp } = setup({ stored: { passkeys: { enabled: true } } });
    const body = { passkeys: { enabled: false } };

    await expect(service.updateSettings(body, actor)).rejects.toMatchObject({
      details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED },
    });
    expect(storeSet).not.toHaveBeenCalled();

    await expect(service.updateSettings(body, actor, { withToken: true })).resolves.toMatchObject({
      passkeys: { enabled: false },
    });
    expect(consumeStepUp).toHaveBeenCalledTimes(2);
  });

  test('re-sending passkeys off when they are already off is not a transition and needs nothing', async () => {
    const { service, storeSet, consumeStepUp } = setup({
      stored: { passkeys: { enabled: false } },
    });

    await expect(
      service.updateSettings({ passkeys: { enabled: false } }, actor)
    ).resolves.toMatchObject({ passkeys: { enabled: false } });
    expect(consumeStepUp).not.toHaveBeenCalled();
    expect(storeSet).toHaveBeenCalled();
  });

  // The old password-less exemption let an SSO-only caller turn passkeys off on session authority
  // alone. With the step-up, an SSO-only caller gets a token from a recent login instead, and no
  // caller is exempt.
  test('a password-less (SSO-only) caller turning passkeys off spends a step-up too', async () => {
    const { service, storeSet, consumeStepUp } = setup({
      stored: { passkeys: { enabled: true } },
      actor: { password: null },
      exempt: true,
    });

    await expect(
      service.updateSettings({ passkeys: { enabled: false } }, actor)
    ).rejects.toMatchObject({ details: { code: MFA_ERROR_CODES.REAUTH_REQUIRED } });
    expect(storeSet).not.toHaveBeenCalled();
    await expect(
      service.updateSettings({ passkeys: { enabled: false } }, actor, { withToken: true })
    ).resolves.toMatchObject({ passkeys: { enabled: false } });
    expect(consumeStepUp).toHaveBeenCalledTimes(2);
  });

  /**
   * An absent object is left as stored at write time. Rewritten from the read at the top instead,
   * a passkeys-only save would put back whatever `mode` a concurrent save had just set: a downgrade
   * nobody stepped up for.
   */
  test('a passkeys-only save leaves a concurrent raise in place rather than reverting it', async () => {
    const concurrent = setup({
      stored: { mfa: { mode: 'off', graceDays: 7 }, passkeys: { enabled: true } },
      actor: { password: null },
      exempt: true,
      onTransaction(setStored) {
        setStored({ mfa: { mode: 'required', graceDays: 7 }, passkeys: { enabled: true } });
      },
    });

    await concurrent.service.updateSettings({ passkeys: { enabled: false } }, actor, {
      withToken: true,
    });

    expect(concurrent.storeSet).toHaveBeenCalledWith({
      key: 'security-settings',
      value: expect.objectContaining({
        mfa: { mode: 'required', graceDays: 7 },
        passkeys: { enabled: false },
      }),
    });
  });

  test('a trust-only save is not refused for a role change it is not making', async () => {
    // Before, the stale role list read at the top was compared with the fresh one, so a colleague
    // adding a required role mid-save read as this save removing it -- a "relaxation" -- and the
    // save that touched no role row at all was refused.
    const { service, storeSet } = setup({
      stored: {
        mfa: { mode: 'optional', graceDays: 7 },
        trustedDevices: { enabled: true, days: 30 },
      },
      onTransaction(setStored) {
        setStored({
          mfa: { mode: 'optional', graceDays: 7 },
          trustedDevices: { enabled: true, days: 30 },
        });
      },
    });

    await expect(
      service.updateSettings({ trustedDevices: { enabled: true, days: 14 } }, actor)
    ).resolves.toMatchObject({ trustedDevices: { enabled: true, days: 14 } });
    expect(storeSet).toHaveBeenCalled();
  });

  test('clearing the required roles writes only the rows that were flagged', async () => {
    const { service, roles } = setup({ enrolled: true });
    const before = roles.map((role) => ({ ...role }));

    // Dropping a required role is a relaxation, so it spends a step-up like any other.
    await service.updateSettings(
      { mfa: { mode: 'optional', graceDays: 7, requiredRoles: [] } },
      actor,
      { withToken: true }
    );

    // Role 3 was already `false` and role 1 was `null`: neither is a row this save should touch.
    expect(roles.find((r) => r.id === 3)).toEqual(before.find((r) => r.id === 3));
    expect(roles.find((r) => r.id === 1)).toEqual(before.find((r) => r.id === 1));
    expect(roles.find((r) => r.id === 2)!.mfaRequired).toBe(false);
  });
});
