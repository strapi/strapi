import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { createStepUp, REAUTH_EVENT, type StepUpDeps } from '../mfa-step-up';
import { hashTrustToken } from '../mfa-trusted-devices';

type Row = Record<string, any>;

/** The `where` shapes the step-up module writes: equality, `null` and `$gt`/`$lt` on dates. */
const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([key, condition]) => {
    if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
      if ('$gt' in condition) return new Date(row[key]) > condition.$gt;
      if ('$lt' in condition) return new Date(row[key]) < condition.$lt;
    }
    return row[key] === condition;
  });

const USERS: Record<string, Row> = {
  '1': { id: 1, password: 'hash' },
  '2': { id: 2, password: null },
};

const buildStepUp = (overrides: Partial<StepUpDeps> = {}) => {
  const rows: Row[] = [];
  const stepUpQuery = {
    create: vi.fn(async ({ data }: { data: Row }) => {
      rows.push({ id: rows.length + 1, ...data });
      return data;
    }),
    count: vi.fn(async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where)).length),
    deleteMany: vi.fn(async ({ where }: { where: Row }) => {
      const doomed = rows.filter((r) => matches(r, where));
      doomed.forEach((row) => rows.splice(rows.indexOf(row), 1));
      return { count: doomed.length };
    }),
  };

  const strapi = {
    features: { future: { isEnabled: () => true } },
    db: {
      query: vi.fn((uid: string) => {
        if (uid === 'admin::mfa-step-up') return stepUpQuery;
        if (uid === 'admin::user') {
          return { findOne: vi.fn(async ({ where }: { where: Row }) => USERS[String(where.id)]) };
        }
        throw new Error(`unexpected uid ${uid}`);
      }),
    },
  } as unknown as Core.Strapi;

  const deps: StepUpDeps = {
    strapi,
    isEnrolled: vi.fn(async () => false),
    hasActiveTotp: vi.fn(async () => false),
    countUnusedRecoveryCodes: vi.fn(async () => 0),
    countUsablePasskeys: vi.fn(async () => 0),
    passkeysUsable: vi.fn(async () => true),
    assertFactor: vi.fn(async () => {}),
    assertPassword: vi.fn(async () => {}),
    verifyReauthAssertion: vi.fn(async () => {}),
    sessionFamily: vi.fn(async (sessionId?: string) =>
      sessionId ? { familyId: `family-of-${sessionId}`, startedAt: new Date(), sso: false } : null
    ),
    announce: vi.fn(),
    ...overrides,
  };

  return { stepUp: createStepUp(deps), deps, rows };
};

/** A request of `userId` on session `sessionId`, carrying `token` in the step-up header. */
const ctxOf = (
  userId: string,
  { sessionId = 's1', token, state = {} }: { sessionId?: string; token?: string; state?: Row } = {}
) =>
  ({
    state: { user: USERS[userId], session: { id: sessionId }, ...state },
    get: (name: string) => (name.toLowerCase() === 'x-strapi-reauth' ? (token ?? '') : ''),
  }) as any;

const enrolledWith = (factors: { totp?: boolean; codes?: number; passkeys?: number }) => ({
  isEnrolled: vi.fn(async () => true),
  hasActiveTotp: vi.fn(async () => factors.totp ?? false),
  countUnusedRecoveryCodes: vi.fn(async () => factors.codes ?? 0),
  countUsablePasskeys: vi.fn(async () => factors.passkeys ?? 0),
});

afterEach(() => {
  vi.useRealTimers();
});

describe('step-up: issuing', () => {
  test('stores only the hash, bound to the user, login family, action, subject and method', async () => {
    const { stepUp, rows, deps } = buildStepUp();

    const { reauthToken, expiresIn } = await stepUp.issue(ctxOf('1'), {
      action: 'mfa.users.reset',
      subjectId: 9,
      method: 'password',
      password: 'pw',
    });

    expect(expiresIn).toBe(90);
    // 32 bytes of base64url
    expect(reauthToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tokenHash: hashTrustToken(reauthToken),
      userId: 1,
      familyId: 'family-of-s1',
      action: 'mfa.users.reset',
      subjectId: '9',
      method: 'password',
    });
    expect(JSON.stringify(rows)).not.toContain(reauthToken);
    expect(deps.announce).toHaveBeenCalledWith(REAUTH_EVENT, {
      userId: '1',
      method: 'password',
      action: 'mfa.users.reset',
      subjectId: '9',
    });
  });

  test('a subject is required for an action on another user, and refused for any other', async () => {
    const { stepUp } = buildStepUp();

    await expect(
      stepUp.issue(ctxOf('1'), { action: 'mfa.users.reset', method: 'password', password: 'pw' })
    ).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(
      stepUp.issue(ctxOf('1'), {
        action: 'mfa.disable',
        subjectId: 9,
        method: 'password',
        password: 'pw',
      })
    ).rejects.toMatchObject({ name: 'ValidationError' });
  });

  test('an admin API token cannot obtain one, even with a session-shaped state', async () => {
    const { stepUp, rows, deps } = buildStepUp();
    const ctx = ctxOf('1', {
      state: { auth: { strategy: { name: 'admin-token' }, credentials: { id: 3 } } },
    });

    await expect(
      stepUp.issue(ctx, { action: 'mfa.disable', method: 'password', password: 'pw' })
    ).rejects.toMatchObject({ name: 'ForbiddenError' });
    expect(deps.assertPassword).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);
  });

  test('a failed proof issues nothing', async () => {
    const { stepUp, rows } = buildStepUp({
      assertPassword: vi.fn(async () => {
        throw new Error('Invalid credentials');
      }),
    });

    await expect(
      stepUp.issue(ctxOf('1'), { action: 'mfa.enrol', method: 'password', password: 'nope' })
    ).rejects.toThrow('Invalid credentials');
    expect(rows).toHaveLength(0);
  });
});

describe('step-up: the method matrix', () => {
  test('an enrolled account steps up with a second factor only, never its password', async () => {
    const { stepUp, deps } = buildStepUp(enrolledWith({ totp: true, codes: 3, passkeys: 1 }));

    await expect(
      stepUp.issue(ctxOf('1'), { action: 'mfa.disable', method: 'password', password: 'pw' })
    ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_METHOD_NOT_ALLOWED' } });
    expect(deps.assertPassword).not.toHaveBeenCalled();

    await stepUp.issue(ctxOf('1'), { action: 'mfa.disable', method: 'totp', code: ' 123456 ' });
    expect(deps.assertFactor).toHaveBeenLastCalledWith('1', '123456', 'totp');

    await stepUp.issue(ctxOf('1'), {
      action: 'mfa.disable',
      method: 'recovery',
      code: 'ABCDE-FGHJK',
    });
    expect(deps.assertFactor).toHaveBeenLastCalledWith('1', 'ABCDE-FGHJK', 'recovery');

    const assertion = { id: 'cred' } as never;
    await stepUp.issue(ctxOf('1'), {
      action: 'mfa.disable',
      method: 'passkey',
      challengeToken: 'ct',
      assertion,
    });
    expect(deps.verifyReauthAssertion).toHaveBeenCalledWith('1', 'family-of-s1', 'ct', assertion);
  });

  test('an enrolled account is offered only the factors it holds', async () => {
    const passkeyOnly = buildStepUp(enrolledWith({ passkeys: 2, codes: 1 }));
    expect((await passkeyOnly.stepUp.describe(ctxOf('1'))).reauthMethods).toEqual([
      'passkey',
      'recovery',
    ]);
    await expect(
      passkeyOnly.stepUp.issue(ctxOf('1'), { action: 'mfa.disable', method: 'totp', code: '1' })
    ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_METHOD_NOT_ALLOWED' } });

    const policyOff = buildStepUp({
      ...enrolledWith({ totp: true, passkeys: 1 }),
      passkeysUsable: vi.fn(async () => false),
    });
    expect((await policyOff.stepUp.describe(ctxOf('1'))).reauthMethods).toEqual(['totp']);
  });

  test('describe uses the facts and the row it is handed instead of reading them again', async () => {
    const { stepUp, deps } = buildStepUp();
    const user = { id: 1, password: 'hash' };
    const facts = {
      enrolled: true,
      totp: true,
      recoveryCodes: 2,
      usablePasskeys: 1,
      passkeysUsable: true,
    };

    expect(await stepUp.describe(ctxOf('1'), { user, facts })).toEqual({
      reauthMethods: ['passkey', 'totp', 'recovery'],
      recentLoginUntil: null,
    });
    expect(deps.isEnrolled).not.toHaveBeenCalled();
    expect(deps.hasActiveTotp).not.toHaveBeenCalled();
    expect(deps.countUnusedRecoveryCodes).not.toHaveBeenCalled();
    expect(deps.countUsablePasskeys).not.toHaveBeenCalled();
    expect(deps.passkeysUsable).not.toHaveBeenCalled();
    expect(deps.strapi.db.query).not.toHaveBeenCalledWith('admin::user');

    // A policy that makes the passkeys unusable leaves them out, as a read would
    expect(
      (
        await stepUp.describe(ctxOf('1'), {
          user,
          facts: { ...facts, passkeysUsable: false },
        })
      ).reauthMethods
    ).toEqual(['totp', 'recovery']);
  });

  test('an account with no factor and a local password steps up with its password', async () => {
    const { stepUp, deps } = buildStepUp();

    expect(await stepUp.describe(ctxOf('1'))).toEqual({
      reauthMethods: ['password'],
      recentLoginUntil: null,
    });
    await stepUp.issue(ctxOf('1'), { action: 'mfa.enrol', method: 'password', password: 'pw' });
    expect(deps.assertPassword).toHaveBeenCalledWith(USERS['1'], 'pw');

    await expect(
      stepUp.issue(ctxOf('1'), { action: 'mfa.enrol', method: 'recent-login' })
    ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_METHOD_NOT_ALLOWED' } });
  });

  test('an SSO-only account steps up with a login under five minutes old', async () => {
    const startedAt = new Date('2026-12-10T10:00:00.000Z');
    vi.useFakeTimers({ now: new Date('2026-12-10T10:04:00.000Z') });
    const { stepUp, rows } = buildStepUp({
      sessionFamily: vi.fn(async () => ({ familyId: 'sso-family', startedAt, sso: true })),
    });

    expect(await stepUp.describe(ctxOf('2'))).toEqual({
      reauthMethods: ['recent-login'],
      recentLoginUntil: '2026-12-10T10:05:00.000Z',
    });
    await stepUp.issue(ctxOf('2'), {
      action: 'security-settings.downgrade',
      method: 'recent-login',
    });
    expect(rows[0]).toMatchObject({ familyId: 'sso-family', method: 'recent-login' });
  });

  test('an SSO-only account whose login is older is told to sign in again', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-10T10:05:01.000Z') });
    const { stepUp, rows } = buildStepUp({
      sessionFamily: vi.fn(async () => ({
        familyId: 'sso-family',
        startedAt: new Date('2026-12-10T10:00:00.000Z'),
        sso: true,
      })),
    });

    expect(await stepUp.describe(ctxOf('2'))).toEqual({
      reauthMethods: [],
      recentLoginUntil: null,
    });
    await expect(
      stepUp.issue(ctxOf('2'), { action: 'security-settings.downgrade', method: 'recent-login' })
    ).rejects.toMatchObject({
      name: 'PolicyError',
      details: { code: 'MFA_REAUTH_STALE_LOGIN' },
    });
    expect(rows).toHaveLength(0);
  });

  test('an account with a password is never offered a recent login, however fresh', async () => {
    const { stepUp } = buildStepUp();

    await expect(
      stepUp.issue(ctxOf('1'), { action: 'mfa.enrol', method: 'recent-login' })
    ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_METHOD_NOT_ALLOWED' } });
  });
});

describe('step-up: spending', () => {
  const issueFor = async (
    stepUp: ReturnType<typeof createStepUp>,
    body: Parameters<ReturnType<typeof createStepUp>['issue']>[1],
    sessionId = 's1'
  ) => (await stepUp.issue(ctxOf('1', { sessionId }), body)).reauthToken;

  test('a token is spent once', async () => {
    const { stepUp } = buildStepUp();
    const token = await issueFor(stepUp, {
      action: 'mfa.disable',
      method: 'password',
      password: 'p',
    });

    await expect(stepUp.consume(ctxOf('1', { token }), 'mfa.disable')).resolves.toBeUndefined();
    await expect(stepUp.consume(ctxOf('1', { token }), 'mfa.disable')).rejects.toMatchObject({
      name: 'PolicyError',
      details: { code: 'MFA_REAUTH_INVALID' },
    });
  });

  test('a missing header is a 400 that names what is missing', async () => {
    const { stepUp } = buildStepUp();

    await expect(stepUp.consume(ctxOf('1'), 'mfa.disable')).rejects.toMatchObject({
      name: 'ValidationError',
      details: { code: 'MFA_REAUTH_REQUIRED' },
    });
  });

  test('a token does nothing for another action, user, login family or subject', async () => {
    const { stepUp, rows } = buildStepUp();
    const token = await issueFor(stepUp, {
      action: 'mfa.users.reset',
      subjectId: 9,
      method: 'password',
      password: 'p',
    });
    const invalid = { details: { code: 'MFA_REAUTH_INVALID' } };

    await expect(
      stepUp.consume(ctxOf('1', { token }), 'mfa.users.unlock', { subjectId: 9 })
    ).rejects.toMatchObject(invalid);
    await expect(
      stepUp.consume(ctxOf('2', { token }), 'mfa.users.reset', { subjectId: 9 })
    ).rejects.toMatchObject(invalid);
    await expect(
      stepUp.consume(ctxOf('1', { token, sessionId: 'other-login' }), 'mfa.users.reset', {
        subjectId: 9,
      })
    ).rejects.toMatchObject(invalid);
    await expect(
      stepUp.consume(ctxOf('1', { token }), 'mfa.users.reset', { subjectId: 10 })
    ).rejects.toMatchObject(invalid);
    await expect(stepUp.consume(ctxOf('1', { token }), 'mfa.users.reset')).rejects.toMatchObject(
      invalid
    );

    // None of the refusals spent it
    expect(rows).toHaveLength(1);
    await expect(
      stepUp.consume(ctxOf('1', { token }), 'mfa.users.reset', { subjectId: '9' })
    ).resolves.toBeUndefined();
  });

  test('a refresh rotation inside the login family keeps the token usable', async () => {
    const familyOf = (sessionId?: string) =>
      sessionId ? { familyId: 'the-family', startedAt: new Date(), sso: false } : null;
    const { stepUp } = buildStepUp({ sessionFamily: vi.fn(async (id) => familyOf(id)) });
    const token = await issueFor(stepUp, {
      action: 'mfa.disable',
      method: 'password',
      password: 'p',
    });

    await expect(
      stepUp.consume(ctxOf('1', { token, sessionId: 'rotated-session' }), 'mfa.disable')
    ).resolves.toBeUndefined();
  });

  test('a token expires after 90 seconds', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-10T10:00:00.000Z') });
    const { stepUp } = buildStepUp();
    const token = await issueFor(stepUp, {
      action: 'mfa.disable',
      method: 'password',
      password: 'p',
    });

    vi.setSystemTime(new Date('2026-12-10T10:01:29.000Z'));
    await expect(stepUp.peek(ctxOf('1', { token }), 'mfa.disable')).resolves.toBeUndefined();

    vi.setSystemTime(new Date('2026-12-10T10:01:31.000Z'));
    await expect(stepUp.consume(ctxOf('1', { token }), 'mfa.disable')).rejects.toMatchObject({
      details: { code: 'MFA_REAUTH_INVALID' },
    });
  });

  test('peek checks without spending', async () => {
    const { stepUp } = buildStepUp();
    const token = await issueFor(stepUp, {
      action: 'mfa.passkeys.add',
      method: 'password',
      password: 'p',
    });

    await stepUp.peek(ctxOf('1', { token }), 'mfa.passkeys.add');
    await stepUp.peek(ctxOf('1', { token }), 'mfa.passkeys.add');
    await expect(
      stepUp.consume(ctxOf('1', { token }), 'mfa.passkeys.add')
    ).resolves.toBeUndefined();
    await expect(stepUp.peek(ctxOf('1', { token }), 'mfa.passkeys.add')).rejects.toMatchObject({
      details: { code: 'MFA_REAUTH_INVALID' },
    });
  });

  test('an admin API token cannot spend one', async () => {
    const { stepUp } = buildStepUp();
    const token = await issueFor(stepUp, {
      action: 'mfa.disable',
      method: 'password',
      password: 'p',
    });
    const ctx = ctxOf('1', {
      token,
      state: { auth: { strategy: { name: 'admin-token' }, credentials: { id: 3 } } },
    });

    await expect(stepUp.consume(ctx, 'mfa.disable')).rejects.toMatchObject({
      details: { code: 'MFA_REAUTH_INVALID' },
    });
  });

  test('the sweep removes only expired tokens', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-10T10:00:00.000Z') });
    const { stepUp, rows } = buildStepUp();
    await issueFor(stepUp, { action: 'mfa.disable', method: 'password', password: 'p' });
    vi.setSystemTime(new Date('2026-12-10T10:01:00.000Z'));
    await issueFor(stepUp, { action: 'mfa.enrol', method: 'password', password: 'p' });

    vi.setSystemTime(new Date('2026-12-10T10:02:00.000Z'));
    await expect(stepUp.sweepExpiredStepUps()).resolves.toBe(1);
    expect(rows.map((row) => row.action)).toEqual(['mfa.enrol']);
  });
});
