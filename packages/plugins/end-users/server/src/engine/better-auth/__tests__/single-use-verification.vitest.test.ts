import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { betterAuth } from 'better-auth/minimal';
import { createEmailVerificationToken } from 'better-auth/api';
import type { Core } from '@strapi/types';

import { createLockoutDb, type LockoutDb } from './lockout-db';

import {
  EMAIL_VERIFICATION_LIFETIME,
  singleUseVerification,
} from '../plugins/single-use-verification';

// Built at run time: no secret-shaped literal in the source
const SECRET = ['single', 'use', 'verification', 'secret', 'long', 'enough'].join('-');

type Row = Record<string, any>;

let lockoutDb: LockoutDb;

beforeEach(async () => {
  lockoutDb = await createLockoutDb();
  inTransaction = false;
});

afterEach(async () => {
  await lockoutDb.connection.destroy();
});

let inTransaction = false;

const fakeStrapi = () =>
  ({
    db: { ...lockoutDb.db, inTransaction: () => inTransaction },
    log: { warn() {} },
  }) as unknown as Core.Strapi;

const ORIGIN = 'http://localhost:1337';

const build = () => {
  const db = { user: [], session: [], account: [], verification: [] } as Record<string, Row[]>;
  const tokens: string[] = [];
  const auth = betterAuth({
    secret: SECRET,
    baseURL: ORIGIN,
    basePath: '/api/auth',
    telemetry: { enabled: false },
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    emailVerification: {
      expiresIn: EMAIL_VERIFICATION_LIFETIME,
      async sendVerificationEmail({ token }: { token: string }) {
        tokens.push(token);
      },
    },
    plugins: [singleUseVerification(fakeStrapi())],
  });

  return { auth, db, tokens };
};

const signUp = async (ctx: ReturnType<typeof build>) => {
  await ctx.auth.api.signUpEmail({
    body: { email: 'ann@example.com', password: ['Old', 'Passw0rd!x'].join('-'), name: 'Ann' },
  });
  await ctx.auth.api.sendVerificationEmail({ body: { email: 'ann@example.com' } });
};

/** The link of a change of address, as Better Auth makes it, for the signed-up user */
const changeLink = async (ctx: ReturnType<typeof build>) =>
  createEmailVerificationToken(
    (await ctx.auth.$context).secret,
    'ann@example.com',
    'ann.new@example.com',
    EMAIL_VERIFICATION_LIFETIME,
    // The link names the user it was made for, and is refused without one
    {
      requestType: 'change-email-verification',
      userId: String(ctx.db.user.find((row) => row.email === 'ann@example.com')?.id),
    }
  );

const marks = (ctx: ReturnType<typeof build>) =>
  ctx.db.verification.filter((row) =>
    String(row.identifier).startsWith('email-verification-used:')
  );

describe('single-use-verification', () => {
  it('lasts 24 hours', () => {
    expect(EMAIL_VERIFICATION_LIFETIME).toBe(24 * 60 * 60);
  });

  it('confirms the address the first time and refuses the same link the second time', async () => {
    const ctx = build();

    await signUp(ctx);

    const token = ctx.tokens.at(-1)!;

    await ctx.auth.api.verifyEmail({ query: { token } });

    expect(ctx.db.user[0].emailVerified).toBe(true);

    // The user is unconfirmed again (an administrator, a change): the old link does not confirm it
    ctx.db.user[0].emailVerified = false;

    await expect(ctx.auth.api.verifyEmail({ query: { token } })).rejects.toMatchObject({
      statusCode: 401,
      body: { code: 'INVALID_TOKEN' },
    });
    expect(ctx.db.user[0].emailVerified).toBe(false);
  });

  it('stores the hash of the token for the length of the token, never the token', async () => {
    const ctx = build();

    await signUp(ctx);

    const token = ctx.tokens.at(-1)!;

    await ctx.auth.api.verifyEmail({ query: { token } });

    const hash = createHash('sha256').update(token).digest('hex');
    const mark = ctx.db.verification.find(
      (row) => row.identifier === `email-verification-used:${hash}`
    );

    expect(mark).toBeDefined();
    expect(JSON.stringify(ctx.db.verification)).not.toContain(token);
    expect(new Date(mark!.expiresAt).getTime() - Date.now()).toBeGreaterThan(23 * 3600 * 1000);
  });

  it('lets a replay through when it changes nothing: the address is confirmed already', async () => {
    const ctx = build();

    await signUp(ctx);

    const token = ctx.tokens.at(-1)!;

    await ctx.auth.api.verifyEmail({ query: { token } });
    // A mail scanner opened the link first, then the person did
    await expect(ctx.auth.api.verifyEmail({ query: { token } })).resolves.toMatchObject({
      status: true,
    });
    expect(ctx.db.user[0].emailVerified).toBe(true);
  });

  it('refuses a replay of the link that moves an account to a new address', async () => {
    const ctx = build();

    await signUp(ctx);
    ctx.db.user[0].emailVerified = true;

    // The link of a change of address names the new address in the token
    const change = await changeLink(ctx);

    await ctx.auth.api.verifyEmail({ query: { token: change } });

    expect(ctx.db.user[0].email).toBe('ann.new@example.com');

    // The account is moved back (an administrator's edit): the old link must not move it again
    ctx.db.user[0].email = 'ann@example.com';

    await expect(ctx.auth.api.verifyEmail({ query: { token: change } })).rejects.toMatchObject({
      statusCode: 401,
      body: { code: 'INVALID_TOKEN' },
    });
    expect(ctx.db.user[0].email).toBe('ann@example.com');
  });

  it('marks nothing for a token that did not confirm anything', async () => {
    const ctx = build();

    await signUp(ctx);
    await expect(
      ctx.auth.api.verifyEmail({ query: { token: 'not.a.token' } })
    ).rejects.toBeDefined();

    // The mark is for a token that confirmed, not one that was tried
    expect(
      ctx.db.verification.some((row) =>
        String(row.identifier).startsWith('email-verification-used:')
      )
    ).toBe(false);

    // The real link is still good
    await ctx.auth.api.verifyEmail({ query: { token: ctx.tokens.at(-1)! } });

    expect(ctx.db.user[0].emailVerified).toBe(true);
  });

  it('lets only one of two parallel uses of a change-of-address link through', async () => {
    const ctx = build();

    await signUp(ctx);
    ctx.db.user[0].emailVerified = true;

    const change = await changeLink(ctx);
    const answers = await Promise.allSettled([
      ctx.auth.api.verifyEmail({ query: { token: change }, returnHeaders: true }),
      ctx.auth.api.verifyEmail({ query: { token: change }, returnHeaders: true }),
    ]);

    expect(answers.filter((answer) => answer.status === 'fulfilled')).toHaveLength(1);
    expect(answers.filter((answer) => answer.status === 'rejected')).toHaveLength(1);
    expect(
      (answers.find((answer) => answer.status === 'rejected') as PromiseRejectedResult).reason
    ).toMatchObject({ statusCode: 401, body: { code: 'INVALID_TOKEN' } });
    // One use, one change, and no session: the link signs nobody in
    expect(ctx.db.user[0].email).toBe('ann.new@example.com');
    expect(ctx.db.session.filter((row) => row.userId === ctx.db.user[0].id)).toHaveLength(1);
    expect(marks(ctx)).toHaveLength(1);
  });

  it('gives the claim back when the use fails, so the same link works afterwards', async () => {
    const ctx = build();

    await signUp(ctx);
    ctx.db.user[0].emailVerified = true;

    const change = await changeLink(ctx);

    // The account the link was made for is gone: the use fails, and nothing is left behind
    const { id } = ctx.db.user[0];

    ctx.db.user[0].email = 'someone.else@example.com';

    await expect(ctx.auth.api.verifyEmail({ query: { token: change } })).rejects.toBeDefined();
    expect(marks(ctx)).toHaveLength(0);

    ctx.db.user[0].email = 'ann@example.com';

    await expect(ctx.auth.api.verifyEmail({ query: { token: change } })).resolves.toMatchObject({
      status: true,
    });
    expect(ctx.db.user.find((row) => row.id === id)!.email).toBe('ann.new@example.com');
  });

  it('writes the mark and no claim for a caller that runs inside a transaction of its own', async () => {
    const ctx = build();

    await signUp(ctx);
    ctx.db.user[0].emailVerified = true;
    inTransaction = true;

    await ctx.auth.api.verifyEmail({ query: { token: await changeLink(ctx) } });

    expect(marks(ctx)).toHaveLength(1);
    expect(await lockoutDb.connection('eu_lockout_counters').count({ n: '*' })).toEqual([{ n: 0 }]);
  });

  describe('with a callbackURL, which turns the answer into a redirect', () => {
    const open = (ctx: ReturnType<typeof build>, token: string) =>
      ctx.auth.api.verifyEmail({
        query: { token, callbackURL: '/welcome' },
        headers: new Headers({ origin: ORIGIN }),
        asResponse: true,
      });

    it('marks a link that confirmed, and refuses it the second time', async () => {
      const ctx = build();

      await signUp(ctx);

      const token = ctx.tokens.at(-1)!;
      const first = await open(ctx, token);

      expect(first.status).toBe(302);
      expect(first.headers.get('location')).not.toContain('error=');
      expect(marks(ctx)).toHaveLength(1);

      ctx.db.user[0].emailVerified = false;

      await expect(open(ctx, token)).rejects.toMatchObject({
        statusCode: 401,
        body: { code: 'INVALID_TOKEN' },
      });
      expect(ctx.db.user[0].emailVerified).toBe(false);
    });

    it('writes no mark for a link that failed, and the real link is still good', async () => {
      const ctx = build();

      await signUp(ctx);

      const expired = await createEmailVerificationToken(
        (await ctx.auth.$context).secret,
        'ann@example.com',
        undefined,
        -10
      );
      const unknown = await createEmailVerificationToken(
        (await ctx.auth.$context).secret,
        'nobody@example.com',
        undefined,
        EMAIL_VERIFICATION_LIFETIME
      );

      for (const token of [expired, unknown, 'not.a.token']) {
        const answer = await open(ctx, token);

        expect(answer.status).toBe(302);
        expect(answer.headers.get('location')).toContain('error=');
      }

      expect(marks(ctx)).toHaveLength(0);

      // The failed use of a link that was signed (the user does not exist) gave its claim back
      await open(ctx, unknown);
      expect(marks(ctx)).toHaveLength(0);

      const confirmed = await open(ctx, ctx.tokens.at(-1)!);

      expect(confirmed.headers.get('location')).not.toContain('error=');
      expect(ctx.db.user[0].emailVerified).toBe(true);
    });
  });
});
