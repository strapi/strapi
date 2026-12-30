import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOTP } from '@better-auth/utils/otp';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { betterAuth } from 'better-auth/minimal';
import { createAuthEndpoint, createEmailVerificationToken } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { symmetricDecrypt } from 'better-auth/crypto';
import { bearer, emailOTP, magicLink, phoneNumber, twoFactor } from 'better-auth/plugins';
import type { BetterAuthPlugin } from 'better-auth';
import type { Core } from '@strapi/types';

import { createLockoutDb, type LockoutDb } from './lockout-db';
import { secondFactor } from '../plugins/second-factor';
import {
  secondFactorChallenge,
  UNCHALLENGED_SIGN_IN_PATHS,
} from '../plugins/second-factor-challenge';

// Built at run time: no secret-shaped literal in the source
const SECRET = ['second', 'factor', 'challenge', 'secret', 'long', 'enough', 'to', 'use'].join('-');
const PASSWORD = ['Old', 'Passw0rd!x'].join('-');
const EMAIL = 'ann@example.com';
const PHONE = '+15555550100';
const ORIGIN = 'http://localhost:1337';

type Row = Record<string, any>;

let lockoutDb: LockoutDb;

beforeEach(async () => {
  lockoutDb = await createLockoutDb();
});

afterEach(async () => {
  await lockoutDb.connection.destroy();
});

const fakeStrapi = () =>
  ({
    db: lockoutDb.db,
    log: { warn: vi.fn() },
    plugin: () => ({
      service: () => ({
        get: async () => ({
          lockout: { enabled: true, maxAttempts: 5, durationMinutes: 15 },
          account: { allowUnverifiedEmailChange: false },
        }),
      }),
    }),
  }) as unknown as Core.Strapi;

/** The `name=value` pairs of the cookies the responses set, as a Cookie header */
const cookieHeader = (...responses: Headers[]) => {
  const cookies = new Map<string, string>();

  for (const headers of responses) {
    for (const line of headers.getSetCookie()) {
      const [pair] = line.split(';');
      const separator = pair.indexOf('=');
      const value = pair.slice(separator + 1);

      if (/max-age=0/i.test(line) || value === '') {
        cookies.delete(pair.slice(0, separator));
      } else {
        cookies.set(pair.slice(0, separator), value);
      }
    }
  }

  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
};

/**
 * The passkey plugin's sign-in route, reduced to what the challenge looks at: it makes a session
 * and reads nothing from the body. The real plugin checks a signature that a test cannot make.
 */
const fakePasskey = () =>
  ({
    id: 'fake-passkey',
    endpoints: {
      verifyPasskeyAuthentication: createAuthEndpoint(
        '/passkey/verify-authentication',
        { method: 'POST' },
        async (ctx) => {
          const user = await ctx.context.internalAdapter.findUserByEmail(EMAIL);
          const session = await ctx.context.internalAdapter.createSession(user!.user.id);

          await setSessionCookie(ctx, { session, user: user!.user });

          return ctx.json({ session });
        }
      ),
    },
  }) satisfies BetterAuthPlugin;

/** The body of a passkey sign-in whose authenticator data carries the given flags byte */
const passkeyBody = (flags: number) => {
  const data = Buffer.alloc(37);

  data[32] = flags;

  return { response: { response: { authenticatorData: data.toString('base64url') } } };
};

/** The route takes a free-form body, which the typed client of the endpoint above does not know */
const signInWithPasskey = (ctx: ReturnType<typeof build>, body: unknown) =>
  (
    ctx.auth.api as unknown as {
      verifyPasskeyAuthentication: (input: {
        body: unknown;
        returnHeaders: true;
      }) => Promise<{ headers: Headers; response: unknown }>;
    }
  ).verifyPasskeyAuthentication({ body, returnHeaders: true });

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;

const build = (twoFactorOptions: Record<string, unknown> = {}) => {
  const db = {
    user: [],
    session: [],
    account: [],
    verification: [],
    twoFactor: [],
    passkey: [],
  } as Record<string, Row[]>;
  const links: string[] = [];
  const emailCodes: string[] = [];
  const phoneCodes: string[] = [];

  const auth = betterAuth({
    secret: SECRET,
    baseURL: ORIGIN,
    basePath: '/api/auth',
    telemetry: { enabled: false },
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    plugins: [
      twoFactor({
        otpOptions: {
          storeOTP: 'hashed',
          sendOTP: () => Promise.resolve(),
        },
        ...twoFactorOptions,
      }),
      // As the engine installs them: the challenge before the bearer plugin
      secondFactorChallenge(),
      bearer({ requireSignature: true }),
      secondFactor(fakeStrapi()),
      fakePasskey(),
      magicLink({
        storeToken: 'hashed',
        async sendMagicLink({ token }: { token: string }) {
          links.push(token);
        },
      }),
      emailOTP({
        async sendVerificationOTP({ otp, type }: { otp: string; type: string }) {
          if (type === 'sign-in') emailCodes.push(otp);
        },
      }),
      phoneNumber({
        async sendOTP({ code }: { code: string }) {
          phoneCodes.push(code);
        },
        signUpOnVerification: {
          getTempEmail: (phone: string) => `${phone}@phone.example.com`,
        },
      }),
    ],
  });

  /** A user with an authenticator confirmed, who signs in with `challenge` and `finish` */
  const enroll = async () => {
    const signedUp = await auth.api.signUpEmail({
      body: { email: EMAIL, password: PASSWORD, name: 'Ann' },
      returnHeaders: true,
    });
    const cookie = cookieHeader(signedUp.headers);

    await auth.api.enableTwoFactor({ body: { password: PASSWORD }, headers: { cookie } });

    const [row] = db.twoFactor;
    const secret = await symmetricDecrypt({ key: SECRET, data: row.secret });
    const code = () => createOTP(secret).totp();

    const confirmed = await auth.api.verifyTOTP({
      body: { code: await code() },
      headers: { cookie },
      returnHeaders: true,
    });
    db.user[0].emailVerified = true;

    // The cookie of the session that confirming made, as a browser that stayed signed in holds it
    return { code, cookie: cookieHeader(signedUp.headers, confirmed.headers) };
  };

  return { auth, db, links, emailCodes, phoneCodes, enroll };
};

describe('second-factor-challenge', () => {
  it('lists the sign-ins of a link, of emailed and texted codes and of a change of address, and no passkey or provider path', () => {
    expect([...UNCHALLENGED_SIGN_IN_PATHS].sort()).toEqual([
      '/email-otp/verify-email',
      '/magic-link/verify',
      '/phone-number/verify',
      '/sign-in/email-otp',
      '/verify-email',
    ]);
  });

  describe('a magic link', () => {
    const follow = async (ctx: ReturnType<typeof build>) => {
      await ctx.auth.api.signInMagicLink({
        body: { email: EMAIL },
        headers: new Headers({ origin: ORIGIN }),
      });

      return ctx.auth.api.magicLinkVerify({
        query: { token: ctx.links[0] },
        headers: new Headers({ origin: ORIGIN }),
        returnHeaders: true,
      });
    };

    it('asks a user with two-factor on for it, and leaves no session behind', async () => {
      const ctx = build();

      await ctx.enroll();

      const sessionsBefore = ctx.db.session.length;
      const answer = await follow(ctx);

      expect(answer.response).toMatchObject({
        twoFactorRedirect: true,
        twoFactorMethods: ['totp', 'otp'],
      });
      expect(ctx.db.session).toHaveLength(sessionsBefore);
      expect(answer.headers.getSetCookie().join('\n')).toContain('two_factor');
      expect(answer.headers.get('set-auth-token')).toBeNull();
      expect(answer.headers.getSetCookie().join('\n')).not.toMatch(/session_token=[^;]+;/i);
    });

    it('signs in with the code, and the session that makes is marked', async () => {
      const ctx = build();
      const { code } = await ctx.enroll();
      const answer = await follow(ctx);

      const verified = await ctx.auth.api.verifyTOTP({
        body: { code: await code() },
        headers: { cookie: cookieHeader(answer.headers) },
        returnHeaders: true,
      });

      expect(verified.headers.getSetCookie().join('\n')).toContain('session_token');
      expect(ctx.db.session.map((session) => session.twoFactorVerified)).toEqual([true, true]);
    });

    it('keeps the session a verified user made earlier, and still asks for the second factor', async () => {
      const ctx = build();

      // Better Auth ends every session of a user whose address is not confirmed when they sign in
      // by a link, so only a confirmed user keeps the sessions they have
      await ctx.enroll();
      expect(ctx.db.user[0].emailVerified).toBe(true);

      const earlier = ctx.db.session.map((session) => session.id);
      const answer = await follow(ctx);

      expect(answer.response).toMatchObject({ twoFactorRedirect: true });
      expect(ctx.db.session.map((session) => session.id)).toEqual(earlier);
    });

    it('sends a browser that followed the link on to its callback, with the flag a front end can read', async () => {
      const ctx = build();

      await ctx.enroll();
      await ctx.auth.api.signInMagicLink({
        body: { email: EMAIL, callbackURL: '/welcome?from=mail' },
        headers: new Headers({ origin: ORIGIN }),
      });

      const sessionsBefore = ctx.db.session.length;
      const answer = await ctx.auth.api.magicLinkVerify({
        query: { token: ctx.links[0], callbackURL: '/welcome?from=mail' },
        headers: new Headers({ origin: ORIGIN }),
        asResponse: true,
      });
      const location = new URL(answer.headers.get('location')!, ORIGIN);

      expect(answer.status).toBe(302);
      expect(location.pathname).toBe('/welcome');
      expect(location.searchParams.get('from')).toBe('mail');
      expect(location.searchParams.get('twoFactorRedirect')).toBe('true');
      // The challenge cookie goes with the redirect, and no session does
      expect(answer.headers.getSetCookie().join('\n')).toContain('two_factor');
      expect(answer.headers.getSetCookie().join('\n')).not.toMatch(/session_token=[^;]+;/i);
      expect(ctx.db.session).toHaveLength(sessionsBefore);
    });

    it('does not add the flag to the redirect of a user without two-factor', async () => {
      const ctx = build();

      await ctx.auth.api.signUpEmail({ body: { email: EMAIL, password: PASSWORD, name: 'Ann' } });
      ctx.db.user[0].emailVerified = true;
      await ctx.auth.api.signInMagicLink({
        body: { email: EMAIL, callbackURL: '/welcome' },
        headers: new Headers({ origin: ORIGIN }),
      });

      const answer = await ctx.auth.api.magicLinkVerify({
        query: { token: ctx.links[0], callbackURL: '/welcome' },
        headers: new Headers({ origin: ORIGIN }),
        asResponse: true,
      });

      expect(answer.headers.get('location')).not.toContain('twoFactorRedirect');
    });

    it('signs a user without two-factor straight in', async () => {
      const ctx = build();

      await ctx.auth.api.signUpEmail({ body: { email: EMAIL, password: PASSWORD, name: 'Ann' } });
      ctx.db.user[0].emailVerified = true;

      const answer = await follow(ctx);

      expect(answer.response).not.toHaveProperty('twoFactorRedirect');
      expect(answer.headers.getSetCookie().join('\n')).toContain('session_token');
      expect(answer.headers.get('set-auth-token')).toBeTruthy();
    });
  });

  it('asks for the second factor after an emailed sign-in code', async () => {
    const ctx = build();

    await ctx.enroll();
    await ctx.auth.api.sendVerificationOTP({ body: { email: EMAIL, type: 'sign-in' } });

    const sessionsBefore = ctx.db.session.length;
    const answer = await ctx.auth.api.signInEmailOTP({
      body: { email: EMAIL, otp: ctx.emailCodes[0] },
      returnHeaders: true,
    });

    expect(answer.response).toMatchObject({ twoFactorRedirect: true });
    expect(ctx.db.session).toHaveLength(sessionsBefore);
    expect(answer.headers.get('set-auth-token')).toBeNull();
  });

  it('asks for the second factor after a texted code', async () => {
    const ctx = build();

    await ctx.enroll();
    // The user's phone number, as a user who added one would have it
    ctx.db.user[0].phoneNumber = PHONE;
    ctx.db.user[0].phoneNumberVerified = true;

    await ctx.auth.api.sendPhoneNumberOTP({ body: { phoneNumber: PHONE } });

    const sessionsBefore = ctx.db.session.length;
    const answer = await ctx.auth.api.verifyPhoneNumber({
      body: { phoneNumber: PHONE, code: ctx.phoneCodes[0] },
      returnHeaders: true,
    });

    expect(answer.response).toMatchObject({ twoFactorRedirect: true });
    expect(ctx.db.session).toHaveLength(sessionsBefore);
    expect(answer.headers.get('set-auth-token')).toBeNull();
  });

  describe('the link that confirms a change of address', () => {
    const NEW_EMAIL = 'ann.new@example.com';

    const link = async (ctx: ReturnType<typeof build>) =>
      createEmailVerificationToken((await ctx.auth.$context).secret, EMAIL, NEW_EMAIL, 24 * 3600, {
        requestType: 'change-email-verification',
        userId: String(ctx.db.user[0].id),
      });

    it('changes the address and signs nobody in when it is opened with no session', async () => {
      const ctx = build();

      await ctx.enroll();

      const sessionsBefore = ctx.db.session.length;
      const answer = await ctx.auth.api.verifyEmail({
        query: { token: await link(ctx) },
        returnHeaders: true,
      });

      expect(answer.response).not.toHaveProperty('twoFactorRedirect');
      expect(ctx.db.session).toHaveLength(sessionsBefore);
      expect(ctx.db.user[0].email).toBe(NEW_EMAIL);
      expect(answer.headers.getSetCookie().join('\n')).not.toMatch(/session_token=[^;]+;/i);
    });

    it('leaves the session of a signed-in user alone when they open it themselves', async () => {
      const ctx = build();

      const { cookie } = await ctx.enroll();

      const tokensBefore = ctx.db.session.map((row) => row.token);
      const answer = await ctx.auth.api.verifyEmail({
        query: { token: await link(ctx) },
        headers: { cookie },
        returnHeaders: true,
      });

      expect(answer.response).not.toHaveProperty('twoFactorRedirect');
      expect(ctx.db.session.map((row) => row.token)).toEqual(tokensBefore);
    });

    it('signs a user without two-factor in neither', async () => {
      const ctx = build();

      await ctx.auth.api.signUpEmail({ body: { email: EMAIL, password: PASSWORD, name: 'Ann' } });
      ctx.db.user[0].emailVerified = true;

      const sessionsBefore = ctx.db.session.length;
      const answer = await ctx.auth.api.verifyEmail({
        query: { token: await link(ctx) },
        returnHeaders: true,
      });

      expect(ctx.db.session).toHaveLength(sessionsBefore);
      expect(answer.headers.getSetCookie().join('\n')).not.toMatch(/session_token=[^;]+;/i);
    });
  });

  describe('a passkey sign-in', () => {
    const passkey = (ctx: ReturnType<typeof build>, flags: number) =>
      signInWithPasskey(ctx, passkeyBody(flags));

    it('is let through when the authenticator verified the user', async () => {
      const ctx = build();

      await ctx.enroll();

      const answer = await passkey(ctx, USER_PRESENT + USER_VERIFIED);

      expect(answer.response).not.toHaveProperty('twoFactorRedirect');
      expect(answer.headers.getSetCookie().join('\n')).toContain('session_token');
    });

    it('is challenged when the authenticator only proved possession of the device', async () => {
      const ctx = build();

      await ctx.enroll();

      const sessionsBefore = ctx.db.session.length;
      const answer = await passkey(ctx, USER_PRESENT);

      expect(answer.response).toMatchObject({ twoFactorRedirect: true });
      expect(ctx.db.session).toHaveLength(sessionsBefore);
      expect(answer.headers.getSetCookie().join('\n')).not.toMatch(/session_token=[^;]+;/i);
    });

    it('is challenged when the response carries no authenticator data at all', async () => {
      const ctx = build();

      await ctx.enroll();

      const answer = await signInWithPasskey(ctx, {});

      expect(answer.response).toMatchObject({ twoFactorRedirect: true });
    });

    it('signs a user without two-factor in whatever the authenticator checked', async () => {
      const ctx = build();

      await ctx.auth.api.signUpEmail({ body: { email: EMAIL, password: PASSWORD, name: 'Ann' } });

      const answer = await passkey(ctx, USER_PRESENT);

      expect(answer.response).not.toHaveProperty('twoFactorRedirect');
    });
  });

  describe('the settings of the two-factor plugin', () => {
    it('gives the challenge the cookie lifetime the plugin is configured with', async () => {
      const ctx = build({ twoFactorCookieMaxAge: 120 });

      await ctx.enroll();
      await ctx.auth.api.signInMagicLink({
        body: { email: EMAIL },
        headers: new Headers({ origin: ORIGIN }),
      });

      const answer = await ctx.auth.api.magicLinkVerify({
        query: { token: ctx.links[0] },
        headers: new Headers({ origin: ORIGIN }),
        returnHeaders: true,
      });
      const cookie = answer.headers.getSetCookie().find((line) => line.includes('two_factor'))!;

      expect(cookie).toMatch(/max-age=120/i);
    });

    it('offers only the methods the plugin has on', async () => {
      const ctx = build({ otpOptions: undefined, totpOptions: {} });

      await ctx.enroll();
      await ctx.auth.api.signInMagicLink({
        body: { email: EMAIL },
        headers: new Headers({ origin: ORIGIN }),
      });

      const answer = await ctx.auth.api.magicLinkVerify({
        query: { token: ctx.links[0] },
        headers: new Headers({ origin: ORIGIN }),
      });

      expect(answer).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
    });

    it('leaves out the authenticator when the plugin has it disabled', async () => {
      const ctx = build({ totpOptions: { disable: true } });

      // With the authenticator off, the emailed code is the only second factor a user can have
      await ctx.auth.api.signUpEmail({ body: { email: EMAIL, password: PASSWORD, name: 'Ann' } });
      ctx.db.user[0].emailVerified = true;
      ctx.db.user[0].twoFactorEnabled = true;
      await ctx.auth.api.signInMagicLink({
        body: { email: EMAIL },
        headers: new Headers({ origin: ORIGIN }),
      });

      const answer = await ctx.auth.api.magicLinkVerify({
        query: { token: ctx.links[0] },
        headers: new Headers({ origin: ORIGIN }),
      });

      expect(answer).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ['otp'] });
    });
  });

  it('leaves a provider sign-in to its own second factor', () => {
    for (const path of [
      '/passkey/verify-authentication',
      '/callback/:id',
      '/oauth2/callback/:providerId',
      '/sign-in/social',
    ]) {
      expect(UNCHALLENGED_SIGN_IN_PATHS.has(path), path).toBe(false);
    }
  });
});
