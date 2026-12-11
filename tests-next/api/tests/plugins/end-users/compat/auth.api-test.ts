/**
 * The Users & Permissions compatible sign-in, `POST /api/auth/local`, over the whole stack. The
 * file's setup (the app, the config and the helpers) is at the top; each area has its own
 * `describe`. The rate-limit case needs rate limiting on, so it runs in a second app of its own.
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createClient, type Client, type TestApp } from '../../../helpers';
import {
  bearer,
  PROFILE_UID,
  TEST_ORIGIN,
  TEST_PASSWORD as PASSWORD,
  USER_UID,
} from '../utils/constants';
import { compatConfig, hashedConfirmationToken, recordCompletedMigration } from '../utils/compat';
import {
  createSignedInUser,
  emptyTables,
  reloadEngine as reloadEngineIn,
  resetRoles,
  scaffoldEndUsersFixtures,
  seedUpUser as seedUpUserIn,
  setRolePermissions,
  setSettings as setSettingsIn,
  type SeedUpUserOptions,
} from '../utils/end-users-fixtures';
import { ENGINE_UIDS, row } from '../utils/permissions';
import { scaffoldFixtureTypes } from '../utils/fixtures';
import { clearSentEmails, emailsAfter, setupEndUsersApp } from '../utils/setup-end-users-app';

const WRONG = 'not-the-password';
const INVALID = 'Invalid identifier or password';
const SESSION_UID = 'plugin::end-users.session';

let ctx: TestApp;
let rq: Client;

const seedUpUser = (opts: SeedUpUserOptions) => seedUpUserIn(ctx.server, opts);

const setSettings = (patch: Record<string, unknown>) => setSettingsIn(ctx.server, patch);

const reloadEngine = () => reloadEngineIn(ctx.server);

/** What `entry.create` was emitted with, collected by a listener the app registers at bootstrap. */
const createdEntries = () =>
  runInServer<Array<{ uid: string; entry: Record<string, unknown> }>>(
    ctx.server,
    'auth',
    'created'
  );

const signIn = (identifier: unknown, password: unknown = PASSWORD, extra = {}) =>
  rq.post('/api/auth/local', { body: { identifier, password, ...extra } });

const register = (body: Record<string, unknown>) => rq.post('/api/auth/local/register', { body });

const resetState = async () => {
  await emptyTables(ctx.server, [PROFILE_UID, ...ENGINE_UIDS]);
  await resetRoles(ctx.server);
  await setSettings({
    methods: { emailPassword: true, username: true },
    signUp: { enabled: true, requireEmailVerification: false, registrationFields: [] },
  });
};

describe('end-users compat: sign-in', () => {
  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-auth',
      pluginConfig: { ...compatConfig(), trustedOrigins: [TEST_ORIGIN] },
      // A profile field a registration may carry
      profileAttributes: { company: { type: 'string' } },
      scaffold(app) {
        // `api::note.note`, the type the governed route below is granted on
        scaffoldFixtureTypes(app);
        scaffoldEndUsersFixtures(app);
        // The two routes pinned to the old strategy name, and the `entry.create` listener
        scaffoldServerScript(app, path.join(__dirname, 'server/auth.js'));
        // The migration record an old confirmation link is judged by
        scaffoldServerScript(app, path.join(__dirname, 'server/legacy-tokens.js'));
      },
    });
    rq = createClient(ctx.server);
  });

  describe('the users-permissions strategy', () => {
    it('is named users-permissions and exposes one role of type authenticated', async () => {
      const { token } = await createSignedInUser(rq, 'compat-role@example.com');

      const res = await rq.get('/api/end-users-test/strategy', { headers: bearer(token) });

      expect(res.status).toBe(200);
      expect(res.body.name).toBe('users-permissions');
      expect(res.body.role).toMatchObject({ id: expect.any(Number), type: 'authenticated' });
    });

    it('lets a role holding an api:: permission row govern a Content API route', async () => {
      const { token } = await createSignedInUser(rq, 'compat-governed@example.com');

      const refused = await rq.get('/api/end-users-test/governed', { headers: bearer(token) });

      expect(refused.status).toBe(403);

      await setRolePermissions(ctx.server, 'authenticated', [row('api::note.note.find')]);

      const allowed = await rq.get('/api/end-users-test/governed', { headers: bearer(token) });

      expect(allowed.status).toBe(200);
    });
  });

  beforeEach(resetState);

  afterAll(stopAllServers);

  describe('POST /api/auth/local', () => {
    it('signs in by email or username and returns { jwt, user } with no role', async () => {
      const seeded = await seedUpUser({ email: 'ann@example.com', username: 'ann' });

      const byEmail = await signIn('Ann@Example.com');
      const byUsername = await signIn('ANN', PASSWORD, { deviceId: 'device-1' });

      for (const res of [byEmail, byUsername]) {
        expect(res.status).toBe(200);
        expect(res.body.jwt).toEqual(expect.any(String));
        expect(res.body.user).toMatchObject({
          id: seeded.id,
          documentId: seeded.documentId,
          email: 'ann@example.com',
          username: 'ann',
          provider: 'local',
          confirmed: true,
          blocked: false,
        });
        expect(res.body.user).not.toHaveProperty('role');
      }
    });

    it('returns a jwt that is not a JWT and works as a Bearer token on a Content API route', async () => {
      await seedUpUser({ email: 'bea@example.com' });

      const res = await signIn('bea@example.com');

      expect(res.body.jwt.split('.')).not.toHaveLength(3);
      expect(res.body.jwt.startsWith('eyJ')).toBe(false);

      const me = await rq.get('/api/users/me', { headers: bearer(res.body.jwt) });

      expect(me.status).toBe(200);
      expect(me.body.email).toBe('bea@example.com');
    });

    it('answers wrong password, unknown user and a password-less account with the same 400', async () => {
      await seedUpUser({ email: 'cy@example.com', username: 'cy' });
      await seedUpUser({ email: 'dee@example.com', credential: false });

      const answers = [
        await signIn('cy@example.com', WRONG),
        await signIn('nobody@example.com'),
        await signIn('dee@example.com'),
        await signIn('cy', WRONG),
        await signIn('nobody'),
        await signIn('nobody@@example', WRONG),
      ];

      for (const res of answers) {
        expect(res.status).toBe(400);
        expect(res.body).toEqual(answers[0].body);
      }

      expect(answers[0].body.error).toMatchObject({ name: 'ApplicationError', message: INVALID });
    });

    it('signs in a username the native username sign-in would refuse', async () => {
      await seedUpUser({ email: 'jd@example.com', username: 'john-doe' });
      await seedUpUser({ email: 'jo@example.com', username: 'jo' });

      for (const username of ['john-doe', 'JO']) {
        const res = await signIn(username);

        expect(res.status).toBe(200);
        expect(res.body.jwt).toEqual(expect.any(String));
      }
    });

    it('signs in with a migrated bcrypt hash', async () => {
      await seedUpUser({ email: 'eve@example.com', hash: 'bcrypt' });

      const res = await signIn('eve@example.com');

      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));
    });

    it('gives unconfirmed and blocked users the users-permissions 400 messages', async () => {
      await setSettings({ signUp: { requireEmailVerification: true } });
      await seedUpUser({ email: 'fay@example.com', confirmed: false });
      await seedUpUser({ email: 'gus@example.com', blocked: true });

      const unconfirmed = await signIn('fay@example.com');
      const blocked = await signIn('gus@example.com');

      expect(unconfirmed.status).toBe(400);
      expect(unconfirmed.body.error.message).toBe('Your account email is not confirmed');
      expect(blocked.status).toBe(400);
      expect(blocked.body.error.message).toBe('Your account has been blocked by an administrator');
    });

    it('refuses to register while the email method is off', async () => {
      await setSettings({ methods: { emailPassword: false } });

      const res = await register({
        username: 'offreg',
        email: 'offreg@example.com',
        password: PASSWORD,
      });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ApplicationError',
        message: 'This provider is disabled.',
      });
      expect(
        await queryDb(ctx.server, USER_UID, 'count', { where: { email: 'offreg@example.com' } })
      ).toBe(0);
    });

    it('answers This provider is disabled when the email method is off', async () => {
      await seedUpUser({ email: 'hal@example.com' });
      await setSettings({ methods: { emailPassword: false } });

      const res = await signIn('hal@example.com');

      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ApplicationError',
        message: 'This provider is disabled.',
      });
    });

    it('locks the account after five wrong passwords through /local', async () => {
      await seedUpUser({ email: 'ivy@example.com' });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await signIn('ivy@example.com', WRONG)).status).toBe(400);
      }

      const locked = await signIn('ivy@example.com');

      expect(locked.status).toBe(403);
      expect(locked.body.error).toMatchObject({
        status: 403,
        name: 'ForbiddenError',
        details: { code: 'ACCOUNT_LOCKED' },
      });
      expect(locked.body).not.toHaveProperty('jwt');
    });

    it('still signs in with an old over-long password', async () => {
      const long = `Aa1!${'x'.repeat(196)}`;

      await seedUpUser({ email: 'jon@example.com', password: long });

      const res = await signIn('jon@example.com', long);

      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));
    });

    it('keeps private fields out of the user', async () => {
      await seedUpUser({ email: 'kim@example.com', username: 'kim' });

      const res = await signIn('kim@example.com');

      const keys = Object.keys(res.body.user);

      // The profile's readable fields are merged in, so extra keys are allowed
      expect(keys).toEqual(
        expect.arrayContaining([
          'blocked',
          'confirmed',
          'createdAt',
          'documentId',
          'email',
          'id',
          'provider',
          'updatedAt',
          'username',
        ])
      );

      [
        'password',
        'resetPasswordToken',
        'confirmationToken',
        'token',
        'accessToken',
        'refreshToken',
        'banned',
        'emailVerified',
      ].forEach((privateKey) => expect(keys).not.toContain(privateKey));
    });

    it('never shows the carried columns in a user payload', async () => {
      const seeded = await seedUpUser({
        email: 'carried@example.com',
        username: 'carried',
      });

      await queryDb(ctx.server, USER_UID, 'update', {
        where: { documentId: seeded.documentId },
        data: {
          password: randomBytes(30).toString('hex'),
          confirmationToken: randomBytes(20).toString('hex'),
          provider: 'github',
        },
      });

      const signedIn = await signIn('carried@example.com');
      const me = await rq.get('/api/users/me', { headers: bearer(signedIn.body.jwt) });

      expect(me.status).toBe(200);

      for (const payload of [signedIn.body.user, me.body]) {
        expect(payload).not.toHaveProperty('password');
        expect(payload).not.toHaveProperty('confirmationToken');
        // `provider` is derived from the account, not read from the carried column
        expect(payload.provider).toBe('local');
      }
    });
  });

  describe('POST /api/auth/local/register', () => {
    const body = (email: string, extra: Record<string, unknown> = {}) => ({
      username: email.split('@')[0],
      email,
      password: PASSWORD,
      ...extra,
    });

    it('registers and returns { jwt, user } with the default role, one profile and a Registration field stored on it', async () => {
      await setSettings({ signUp: { registrationFields: ['company'] } });

      const res = await register(
        body('Reg@Example.com', { username: 'john-doe', company: 'Acme' })
      );

      expect(res.status).toBe(200);
      expect(res.body.jwt).toEqual(expect.any(String));
      expect(res.body.user).toMatchObject({
        id: expect.any(Number),
        documentId: expect.any(String),
        email: 'reg@example.com',
        username: 'john-doe',
        provider: 'local',
        confirmed: false,
        blocked: false,
        role: { id: expect.any(Number), type: 'authenticated' },
      });

      const profiles = await queryDb<Array<Record<string, unknown>>>(
        ctx.server,
        PROFILE_UID,
        'findMany',
        { where: { user: { documentId: res.body.user.documentId } } }
      );

      expect(profiles).toHaveLength(1);
      expect(profiles[0]).toMatchObject({ company: 'Acme' });

      // The token works as a Bearer token, and the stored username signs in
      const me = await rq.get('/api/users/me', { headers: bearer(res.body.jwt) });
      const again = await signIn('john-doe');

      expect(me.status).toBe(200);
      expect(again.status).toBe(200);
    });

    it('answers the same 400 for a taken email and a taken username', async () => {
      await seedUpUser({ email: 'taken@example.com', username: 'taken' });

      const byEmail = await register(body('TAKEN@example.com', { username: 'other' }));
      const byUsername = await register(body('fresh@example.com', { username: 'Taken' }));

      for (const res of [byEmail, byUsername]) {
        expect(res.status).toBe(400);
        expect(res.body.error).toMatchObject({
          name: 'ApplicationError',
          message: 'Email or Username are already taken',
        });
      }

      expect(byUsername.body).toEqual(byEmail.body);
    });

    it('answers Register action is currently disabled when sign-up is off', async () => {
      await setSettings({ signUp: { enabled: false } });

      const res = await register(body('off@example.com'));

      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ApplicationError',
        message: 'Register action is currently disabled',
      });
    });

    it('returns { user } and sends the confirmation email when verification is on', async () => {
      await setSettings({ signUp: { requireEmailVerification: true } });
      await reloadEngine();
      await clearSentEmails(ctx.server);

      try {
        const res = await register(body('verify@example.com'));

        expect(res.status).toBe(200);
        expect(res.body).not.toHaveProperty('jwt');
        expect(res.body.user).toMatchObject({ email: 'verify@example.com', confirmed: false });
        expect((await emailsAfter(ctx.server, 1)).map((email) => email.subject)).toContain(
          'Confirm your email address'
        );
      } finally {
        await setSettings({ signUp: { requireEmailVerification: false } });
        await reloadEngine();
      }
    });

    it('fires entry.create for the new user', async () => {
      await runInServer(ctx.server, 'auth', 'clearCreated');

      const res = await register(body('event@example.com'));

      expect(res.status).toBe(200);
      expect(await createdEntries()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            uid: USER_UID,
            entry: expect.objectContaining({ email: 'event@example.com' }),
          }),
        ])
      );
    });

    it('refuses a weak password', async () => {
      const res = await register(body('weak@example.com', { password: 'short' }));

      expect(res.status).toBe(400);
      expect(res.body.data).toBeNull();
      expect(res.body.error.status).toBe(400);
      expect(
        await queryDb(ctx.server, USER_UID, 'count', { where: { email: 'weak@example.com' } })
      ).toBe(0);
    });

    it('refuses deviceId', async () => {
      const res = await register(body('device@example.com', { deviceId: 'device-1' }));

      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ApplicationError',
        message: 'Invalid parameters: deviceId',
      });
      expect(
        await queryDb(ctx.server, USER_UID, 'count', { where: { email: 'device@example.com' } })
      ).toBe(0);
    });
  });

  describe('password and email confirmation routes', () => {
    const NEW_PASSWORD = ['N3w', 'Passw0rd!long'].join('-');

    /** The first link in the text of an email */
    const linkOf = (email: { text?: string }) =>
      new URL((email.text ?? '').match(/https?:\/\/\S+/)?.[0] as string);

    const forgot = (body: Record<string, unknown>) =>
      rq.post('/api/auth/forgot-password', { body });

    /** Asks for a reset and reads the code out of the link in the email that was sent */
    const requestCode = async (email: string) => {
      await clearSentEmails(ctx.server);

      const res = await forgot({ email });

      expect(res.status).toBe(200);

      return linkOf((await emailsAfter(ctx.server, 1))[0]).searchParams.get('code') as string;
    };

    const reset = (body: Record<string, unknown>) => rq.post('/api/auth/reset-password', { body });

    const withVerification = async (run: () => Promise<void>) => {
      await setSettings({ signUp: { requireEmailVerification: true } });
      await reloadEngine();

      try {
        await run();
      } finally {
        await setSettings({ signUp: { requireEmailVerification: false } });
        await reloadEngine();
      }
    };

    beforeEach(async () => {
      await setSettings({ redirects: { emailVerified: '/verified', passwordReset: '/reset' } });
    });

    afterEach(async () => {
      await setSettings({ redirects: { emailVerified: null, passwordReset: null } });
    });

    describe('POST /api/auth/forgot-password', () => {
      it('answers { ok: true } for a known and an unknown email and emails a ?code= link', async () => {
        await seedUpUser({ email: 'forgot@example.com' });
        await clearSentEmails(ctx.server);

        const known = await forgot({ email: 'Forgot@Example.com' });
        const unknown = await forgot({ email: 'nobody-here@example.com' });

        expect(known.status).toBe(200);
        expect(known.body).toEqual({ ok: true });
        expect(unknown.status).toBe(200);
        expect(unknown.body).toEqual({ ok: true });

        const emails = await emailsAfter(ctx.server, 1);

        expect(emails).toHaveLength(1);
        expect(emails[0].to).toBe('forgot@example.com');

        const link = linkOf(emails[0]);

        expect(link.pathname).toBe('/reset');
        expect(link.searchParams.get('code')).toEqual(expect.any(String));
      });
    });

    describe('POST /api/auth/reset-password', () => {
      it('resets with code, password and passwordConfirmation, returns { jwt, user }, and the old password stops working', async () => {
        const seeded = await seedUpUser({ email: 'reset@example.com' });
        const code = await requestCode('reset@example.com');

        const res = await reset({
          code,
          password: NEW_PASSWORD,
          passwordConfirmation: NEW_PASSWORD,
        });

        expect(res.status).toBe(200);
        expect(res.body.jwt).toEqual(expect.any(String));
        expect(res.body.user).toMatchObject({ id: seeded.id, email: 'reset@example.com' });

        const me = await rq.get('/api/users/me', { headers: bearer(res.body.jwt) });

        expect(me.status).toBe(200);
        expect((await signIn('reset@example.com', PASSWORD)).status).toBe(400);
        expect((await signIn('reset@example.com', NEW_PASSWORD)).status).toBe(200);
      });

      it('refuses a wrong code and a weak password', async () => {
        await seedUpUser({ email: 'refuse@example.com' });
        const code = await requestCode('refuse@example.com');

        const wrong = await reset({
          code: 'not-a-code',
          password: NEW_PASSWORD,
          passwordConfirmation: NEW_PASSWORD,
        });
        const mismatch = await reset({
          code,
          password: NEW_PASSWORD,
          passwordConfirmation: `${NEW_PASSWORD}x`,
        });
        const weak = await reset({ code, password: 'short', passwordConfirmation: 'short' });

        expect(wrong.status).toBe(400);
        expect(wrong.body.error).toMatchObject({
          name: 'ApplicationError',
          message: 'Incorrect code provided',
        });
        expect(mismatch.status).toBe(400);
        expect(mismatch.body.error.message).toBe('Passwords do not match');
        expect(weak.status).toBe(400);
        expect(weak.body.error).toMatchObject({ details: { code: 'PASSWORD_TOO_WEAK' } });

        // The code was not used up by the refusals
        const ok = await reset({
          code,
          password: NEW_PASSWORD,
          passwordConfirmation: NEW_PASSWORD,
        });

        expect(ok.status).toBe(200);
      });

      it('ends the sessions that existed before the reset: the old token answers 401, the new jwt 200', async () => {
        await seedUpUser({ email: 'revoked@example.com' });

        const { jwt: oldToken } = (await signIn('revoked@example.com')).body;
        const before = await rq.get('/api/users/me', { headers: bearer(oldToken) });
        const code = await requestCode('revoked@example.com');
        const res = await reset({
          code,
          password: NEW_PASSWORD,
          passwordConfirmation: NEW_PASSWORD,
        });

        expect(before.status).toBe(200);
        expect(res.status).toBe(200);
        expect((await rq.get('/api/users/me', { headers: bearer(oldToken) })).status).toBe(401);
        expect((await rq.get('/api/users/me', { headers: bearer(res.body.jwt) })).status).toBe(200);
      });

      it('a native client posting token and newPassword to /reset-password still works', async () => {
        await seedUpUser({ email: 'native@example.com' });
        const token = await requestCode('native@example.com');

        const res = await reset({ token, newPassword: NEW_PASSWORD });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ status: true });
        expect((await signIn('native@example.com', NEW_PASSWORD)).status).toBe(200);
      });
    });

    describe('a blocked user and the reset', () => {
      const sessionsOf = (documentId: string) =>
        queryDb<number>(ctx.server, SESSION_UID, 'count', { where: { userId: documentId } });

      const block = (documentId: string, banned = true) =>
        documents(ctx.server, USER_UID, 'update', {
          documentId,
          data: { banned, banReason: banned ? 'spam' : null },
        });

      it('refuses the reset before anything changes, with the users-permissions answer for a blocked user', async () => {
        const seeded = await seedUpUser({ email: 'blocked-reset@example.com' });
        // Asked for before the block: the email went out
        const code = await requestCode('blocked-reset@example.com');

        await block(seeded.documentId);

        const res = await reset({
          code,
          password: NEW_PASSWORD,
          passwordConfirmation: NEW_PASSWORD,
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatchObject({
          name: 'ApplicationError',
          message: 'Your account has been blocked by an administrator',
        });
        expect(res.body).not.toHaveProperty('jwt');
        expect(await sessionsOf(seeded.documentId)).toBe(0);

        // Nothing changed: once the block is lifted, the old password signs in and the new one does not
        await block(seeded.documentId, false);

        expect((await signIn('blocked-reset@example.com', PASSWORD)).status).toBe(200);
        expect((await signIn('blocked-reset@example.com', NEW_PASSWORD)).status).toBe(400);
      });

      it('sends a blocked user no reset email, and answers them as it answers anyone', async () => {
        const seeded = await seedUpUser({ email: 'blocked-later@example.com' });

        await block(seeded.documentId);
        await clearSentEmails(ctx.server);

        const blocked = await forgot({ email: 'blocked-later@example.com' });
        const unknown = await forgot({ email: 'nobody-blocked@example.com' });

        expect(blocked.status).toBe(200);
        expect(blocked.body).toEqual(unknown.body);

        // A later request for someone else is mailed, and that mail is the only one
        await seedUpUser({ email: 'not-blocked@example.com' });
        expect((await forgot({ email: 'not-blocked@example.com' })).status).toBe(200);

        const sent = await emailsAfter(ctx.server, 1);

        expect(sent.map((email) => email.to)).toEqual(['not-blocked@example.com']);
      });

      it('refuses a native reset of a blocked user with the ban the native sign-in answers, and opens no session', async () => {
        const seeded = await seedUpUser({ email: 'native-blocked@example.com' });
        const token = await requestCode('native-blocked@example.com');

        await block(seeded.documentId);

        const res = await reset({ token, newPassword: NEW_PASSWORD });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('BANNED_USER');
        expect(res.headers.get('set-auth-token')).toBeNull();
        expect(await sessionsOf(seeded.documentId)).toBe(0);

        await block(seeded.documentId, false);

        expect((await signIn('native-blocked@example.com', PASSWORD)).status).toBe(200);
      });
    });

    describe('POST /api/auth/change-password', () => {
      it('changes the password, returns a new jwt and the old session token stops working', async () => {
        await seedUpUser({ email: 'change@example.com' });

        const { jwt: oldToken } = (await signIn('change@example.com')).body;

        const res = await rq.post('/api/auth/change-password', {
          headers: bearer(oldToken),
          body: {
            currentPassword: PASSWORD,
            password: NEW_PASSWORD,
            passwordConfirmation: NEW_PASSWORD,
          },
        });

        expect(res.status).toBe(200);
        expect(res.body.jwt).toEqual(expect.any(String));
        expect(res.body.jwt).not.toBe(oldToken);
        expect(res.body.user).toMatchObject({ email: 'change@example.com' });

        const stale = await rq.get('/api/users/me', { headers: bearer(oldToken) });
        const fresh = await rq.get('/api/users/me', { headers: bearer(res.body.jwt) });

        expect(stale.status).toBe(401);
        expect(fresh.status).toBe(200);
        expect((await signIn('change@example.com', PASSWORD)).status).toBe(400);
        expect((await signIn('change@example.com', NEW_PASSWORD)).status).toBe(200);
      });
    });

    describe('email confirmation', () => {
      it('confirms by the ?confirmation= link, redirects to the configured URL, and answers 400 Invalid token for a bad one', async () => {
        await withVerification(async () => {
          await clearSentEmails(ctx.server);

          const registered = await register({
            username: 'confirm',
            email: 'confirm@example.com',
            password: PASSWORD,
          });

          expect(registered.status).toBe(200);

          const link = linkOf((await emailsAfter(ctx.server, 1))[0]);
          const followed = await rq.get(`${link.pathname}${link.search}`);

          expect(followed.status).toBe(302);
          expect(followed.headers.get('location')).toBe('/verified');
          expect(
            await queryDb(ctx.server, USER_UID, 'count', {
              where: { email: 'confirm@example.com', emailVerified: true },
            })
          ).toBe(1);

          const bad = await rq.get('/api/auth/email-confirmation?confirmation=not-a-token');

          expect(bad.status).toBe(400);
          expect(bad.body.error).toMatchObject({
            name: 'ApplicationError',
            message: 'Invalid token',
          });
        });
      });

      it('confirms an old ?confirmation= link once and redirects, and answers 400 the second time', async () => {
        // The token users-permissions would have mailed: 40 hex characters. The migration keeps
        // it in its column as the SHA-256, and the link works for seven days after the migration
        const token = randomBytes(20).toString('hex');
        const seeded = await seedUpUser({
          email: 'old-link@example.com',
          confirmed: false,
        });

        await recordCompletedMigration(ctx.server, new Date(Date.now() - 24 * 60 * 60 * 1000));
        await queryDb(ctx.server, USER_UID, 'update', {
          where: { documentId: seeded.documentId },
          data: { confirmationToken: hashedConfirmationToken(token) },
        });

        const first = await rq.get(`/api/auth/email-confirmation?confirmation=${token}`);

        expect(first.status).toBe(302);
        expect(first.headers.get('location')).toBe('/verified');

        const stored = await queryDb(ctx.server, USER_UID, 'findOne', {
          where: { documentId: seeded.documentId },
        });

        expect(stored).toMatchObject({ emailVerified: true, confirmationToken: null });

        const second = await rq.get(`/api/auth/email-confirmation?confirmation=${token}`);

        expect(second.status).toBe(400);
        expect(second.body.error).toMatchObject({
          name: 'ApplicationError',
          message: 'Invalid token',
        });
      });

      it('refuses an old ?confirmation= link after the seven days, and one whose token is stored in the clear', async () => {
        const late = randomBytes(20).toString('hex');
        const plain = randomBytes(20).toString('hex');
        const first = await seedUpUser({ email: 'old-link-late@example.com', confirmed: false });
        const second = await seedUpUser({ email: 'old-link-plain@example.com', confirmed: false });

        await queryDb(ctx.server, USER_UID, 'update', {
          where: { documentId: first.documentId },
          data: { confirmationToken: hashedConfirmationToken(late) },
        });
        await queryDb(ctx.server, USER_UID, 'update', {
          where: { documentId: second.documentId },
          data: { confirmationToken: plain },
        });

        // Eight days after the migration: the link has run out
        await recordCompletedMigration(ctx.server, new Date(Date.now() - 8 * 24 * 60 * 60 * 1000));

        const expired = await rq.get(`/api/auth/email-confirmation?confirmation=${late}`);

        expect(expired.status).toBe(400);

        // Within the seven days: the hash is what matches, so a token left in the clear never does
        await recordCompletedMigration(ctx.server, new Date(Date.now() - 24 * 60 * 60 * 1000));

        const unhashed = await rq.get(`/api/auth/email-confirmation?confirmation=${plain}`);

        expect(unhashed.status).toBe(400);
        expect(
          await queryDb(ctx.server, USER_UID, 'findOne', {
            where: { documentId: first.documentId },
          })
        ).toMatchObject({ emailVerified: false });
      });

      it('send-email-confirmation answers { email, sent: true } for an unknown address too', async () => {
        await withVerification(async () => {
          await seedUpUser({ email: 'again@example.com', confirmed: false });
          await clearSentEmails(ctx.server);

          const known = await rq.post('/api/auth/send-email-confirmation', {
            body: { email: 'Again@Example.com' },
          });
          const unknown = await rq.post('/api/auth/send-email-confirmation', {
            body: { email: 'nobody-here@example.com' },
          });

          expect(known.status).toBe(200);
          expect(known.body).toEqual({ email: 'again@example.com', sent: true });
          expect(unknown.status).toBe(200);
          expect(unknown.body).toEqual({ email: 'nobody-here@example.com', sent: true });
          expect((await emailsAfter(ctx.server, 1)).map((email) => email.to)).toEqual([
            'again@example.com',
          ]);
        });
      });

      it('a verification email carries a ?confirmation= link', async () => {
        await withVerification(async () => {
          await clearSentEmails(ctx.server);

          await register({
            username: 'linked',
            email: 'linked@example.com',
            password: PASSWORD,
          });

          const [sent] = await emailsAfter(ctx.server, 1);
          const link = linkOf(sent);

          expect(sent.subject).toBe('Confirm your email address');
          expect(link.pathname).toBe('/api/auth/email-confirmation');
          expect(link.searchParams.get('confirmation')).toEqual(expect.any(String));
        });
      });
    });
  });
});

describe('end-users compat: sign-in rate limit', () => {
  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-auth-rate-limit',
      pluginConfig: {
        ...compatConfig(),
        rateLimit: { enabled: true, storage: 'database' },
      },
      scaffold: scaffoldEndUsersFixtures,
    });
    rq = createClient(ctx.server);
  });

  afterAll(stopAllServers);

  it('answers the sixth attempt with 429', async () => {
    await seedUpUser({ email: 'lee@example.com' });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await signIn('lee@example.com', WRONG)).status).toBe(400);
    }

    const limited = await signIn('lee@example.com', WRONG);

    expect(limited.status).toBe(429);
    // The envelope the old plugin answered with, not Better Auth's own body
    expect(limited.body).toEqual({
      data: null,
      error: {
        status: 429,
        name: 'RateLimitError',
        message: expect.any(String),
        details: {},
      },
    });
  });
});
