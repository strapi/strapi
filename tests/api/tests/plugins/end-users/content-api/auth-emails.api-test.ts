/**
 * The emails the engine sends: the reset email and its link, verification at sign-up, an edited
 * subject, and every step of a change of address (who is asked first, what a tampered or an
 * expired link does, what a mail scanner does to the links). The app captures the emails it
 * sends instead of sending them, so a test reads what the engine wrote.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD as PASSWORD, USER_UID } from '../utils/constants';
import {
  changeEmailToken,
  FROM_FRONT_END,
  NEW_PASSWORD,
  OTHER_PASSWORD,
  resetTemplate,
  setupAuthApp,
  updateTemplate,
} from '../utils/content-api-auth';
import { cookieOf, createRq, until } from '../utils/content-api-request';
import { dataOf } from '../utils/content-api-strapi';
import { settledTotpFromUri } from '../utils/totp';
import { reloadEngine, setSettings } from '../utils/end-users-fixtures';
import {
  clearSentEmails,
  emailsAfter,
  sentEmails,
  TEST_SECRET,
} from '../utils/setup-end-users-app';

let ctx: TestApp;

const rq = createRq(() => ctx.server);
const data = dataOf(() => ctx.server);
const mails = () => sentEmails(ctx.server);

describe('end-users: the emails the engine sends', () => {
  let accounts = 0;

  /**
   * Emails go out once the transaction commits and without holding the response, so they land a
   * moment after it: wait (up to 5 s) until `count` have arrived
   */
  const emailsSent = (count: number) => emailsAfter(ctx.server, count);

  /** The first link in the text of an email, as a path on this server */
  const linkOf = (email: { text?: string }) => {
    const url = new URL((email.text as string).match(/https?:\/\/\S+/)?.[0] as string);

    return `${url.pathname}${url.search}`;
  };

  /** A user who signed up, with the session cookie that signing up gave them */
  const signedUp = async () => {
    accounts += 1;

    const email = `email-${accounts}@example.com`;
    const res = await rq.post('/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Test' },
      headers: FROM_FRONT_END,
    });

    expect(res.statusCode).toBe(200);

    return { email, cookie: cookieOf(res, 'strapi.session_token') };
  };

  /** A user whose address is confirmed, the only kind that may change it */
  const verifiedSignedUp = async () => {
    const user = await signedUp();

    await data.db
      .query(USER_UID)
      .update({ where: { email: user.email }, data: { emailVerified: true } });

    return user;
  };

  beforeAll(async () => {
    ctx = await setupAuthApp({
      name: 'auth-emails',
      pluginConfig: { trustedOrigins: [TEST_ORIGIN] },
    });
  });

  afterAll(stopAllServers);

  beforeEach(async () => {
    await clearSentEmails(ctx.server);
    await setSettings(ctx.server, {
      signUp: { requireEmailVerification: false },
      account: { allowUnverifiedEmailChange: false },
      redirects: { emailVerified: '/verified', passwordReset: '/reset' },
    });
    await reloadEngine(ctx.server);
  });

  afterEach(async () => {
    await resetTemplate(ctx.server, 'end-users.reset-password', 'en');
  });

  it('sends one reset email whose link sets the password once', async () => {
    const { email } = await signedUp();

    await clearSentEmails(ctx.server);

    const requested = await rq.post('/api/auth/request-password-reset', {
      body: { email },
      headers: FROM_FRONT_END,
    });

    expect(requested.statusCode).toBe(200);
    await emailsSent(1);
    expect(await mails()).toHaveLength(1);
    expect((await mails())[0].to).toBe(email);

    // The link lands on the reset page of the settings, with the token
    const followed = await rq.get(linkOf((await mails())[0]));
    const landed = new URL(followed.headers.location, 'http://localhost');

    expect(followed.statusCode).toBe(302);
    expect(landed.pathname).toBe('/reset');

    const token = landed.searchParams.get('token');
    const reset = (newPassword: string) =>
      rq.post('/api/auth/reset-password', {
        body: { newPassword, token },
        headers: FROM_FRONT_END,
      });

    expect((await reset(NEW_PASSWORD)).statusCode).toBe(200);
    expect((await reset(OTHER_PASSWORD)).statusCode).toBe(400);
    expect(
      (
        await rq.post('/api/auth/sign-in/email', {
          body: { email, password: NEW_PASSWORD },
          headers: FROM_FRONT_END,
        })
      ).statusCode
    ).toBe(200);
  });

  it('sends verify-email at sign-up when verification is required, and its link lands on the settings redirect', async () => {
    await setSettings(ctx.server, { signUp: { requireEmailVerification: true } });
    await reloadEngine(ctx.server);

    const res = await rq.post('/api/auth/sign-up/email', {
      body: { email: 'verify-me@example.com', password: PASSWORD, name: 'Test' },
      headers: FROM_FRONT_END,
    });

    expect(res.statusCode).toBe(200);
    await emailsSent(1);
    expect(await mails()).toHaveLength(1);
    expect((await mails())[0].to).toBe('verify-me@example.com');
    expect((await mails())[0].subject).toBe('Confirm your email address');

    const followed = await rq.get(linkOf((await mails())[0]));

    expect(followed.statusCode).toBe(302);
    expect(followed.headers.location).toBe('/verified');
    expect(
      await data.db
        .query(USER_UID)
        .count({ where: { email: 'verify-me@example.com', emailVerified: true } })
    ).toBe(1);
    // The welcome follows the verification, once
    await emailsSent(2);
    expect((await mails()).map((email) => email.subject)).toEqual([
      'Confirm your email address',
      'Welcome',
    ]);
  });

  it('uses the subject an administrator edited on the next reset email', async () => {
    const { email } = await signedUp();

    await updateTemplate(ctx.server, 'end-users.reset-password', 'en', {
      subject: 'Choose a new password for {{ user.email }}',
      html: '<p><a href="{{ url }}">Reset</a></p>',
      text: 'Reset: {{ url }}',
    });
    await clearSentEmails(ctx.server);

    await rq.post('/api/auth/request-password-reset', { body: { email }, headers: FROM_FRONT_END });

    await emailsSent(1);
    expect(await mails()).toHaveLength(1);
    expect((await mails())[0].subject).toBe(`Choose a new password for ${email}`);
  });

  it('refuses a change of address to a user whose current address is not confirmed, and sends nothing', async () => {
    const { email, cookie } = await signedUp();

    await clearSentEmails(ctx.server);

    const changed = await rq.post('/api/auth/change-email', {
      body: { newEmail: 'moved@example.com' },
      headers: { ...FROM_FRONT_END, Cookie: cookie },
    });

    expect(changed.statusCode).toBe(403);
    expect(changed.body.code).toBe('CURRENT_EMAIL_NOT_VERIFIED');
    expect((await mails()).filter((sent) => sent.to === 'moved@example.com')).toHaveLength(0);
    expect(await data.db.query(USER_UID).count({ where: { email } })).toBe(1);
  });

  it('lets an unverified user change the address once an administrator allows it, and asks the new address to confirm', async () => {
    const { email, cookie } = await signedUp();

    // Applies on the next request, with no reload of the engine
    await setSettings(ctx.server, { account: { allowUnverifiedEmailChange: true } });
    await clearSentEmails(ctx.server);

    const changed = await rq.post('/api/auth/change-email', {
      body: { newEmail: 'moved@example.com' },
      headers: { ...FROM_FRONT_END, Cookie: cookie },
    });

    expect(changed.statusCode).toBe(200);
    await emailsSent(1);
    expect(await mails()).toHaveLength(1);
    // No mailbox approved this change, so the new address is the one that has to confirm
    expect((await mails())[0].to).toBe('moved@example.com');
    expect(await data.db.query(USER_UID).count({ where: { email } })).toBe(1);
  });

  it('asks the current address of a verified user first, the new one only once that is approved, and then ends every session', async () => {
    const { email, cookie } = await signedUp();

    await data.db.query(USER_UID).update({ where: { email }, data: { emailVerified: true } });
    await clearSentEmails(ctx.server);

    const changed = await rq.post('/api/auth/change-email', {
      body: { newEmail: 'approved@example.com' },
      headers: { ...FROM_FRONT_END, Cookie: cookie },
    });

    expect(changed.statusCode).toBe(200);
    await emailsSent(1);
    expect(await mails()).toHaveLength(1);
    // Only the mailbox the user already owns is asked at first, so a stolen session cannot move
    // the address to one of its own
    expect((await mails())[0].to).toBe(email);

    const approval = (await mails())[0];

    await clearSentEmails(ctx.server);

    // Opened from the mailbox, with no session
    expect((await rq.get(linkOf(approval))).statusCode).toBe(302);
    await emailsSent(1);
    expect((await mails())[0].to).toBe('approved@example.com');
    expect(await data.db.query(USER_UID).count({ where: { email } })).toBe(1);

    const proof = (await mails())[0];

    const proven = await rq.get(linkOf(proof));

    expect(proven.statusCode).toBe(302);
    expect(await data.db.query(USER_UID).count({ where: { email: 'approved@example.com' } })).toBe(
      1
    );

    // The session that asked for the change is gone, and the link, opened with none, makes none
    const old = await rq.get('/api/auth/get-session', { headers: { cookie } });

    expect(old.body).toBeNull();

    const made = cookieOf(proven, 'strapi.session_token');

    expect(made === undefined || made === 'strapi.session_token=').toBe(true);
    expect(proven.headers['set-auth-token']).toBeUndefined();
  });

  describe('the proof link of a change of address, for a user with two-factor on', () => {
    /** A verified user whose authenticator is confirmed, with the session that confirming made */
    const enrolled = async () => {
      const { email, cookie } = await verifiedSignedUp();
      const enabled = await rq.post('/api/auth/two-factor/enable', {
        body: { password: PASSWORD },
        headers: { ...FROM_FRONT_END, Cookie: cookie },
      });

      expect(enabled.statusCode).toBe(200);

      const confirmed = await rq.post('/api/auth/two-factor/verify-totp', {
        body: { code: await settledTotpFromUri(enabled.body.totpURI as string, -1) },
        headers: { ...FROM_FRONT_END, Cookie: cookie },
      });

      expect(confirmed.statusCode).toBe(200);

      return { email, cookie: cookieOf(confirmed, 'strapi.session_token') ?? cookie };
    };

    /** Asks for the change and opens the approval from the mailbox: the proof link, as a path */
    const proofLink = async (email: string, cookie: string, newEmail: string) => {
      await clearSentEmails(ctx.server);
      await rq.post('/api/auth/change-email', {
        body: { newEmail },
        headers: { ...FROM_FRONT_END, Cookie: cookie },
      });

      const approval = await until(async () => (await mails()).find((sent) => sent.to === email), {
        what: 'the approval sent to the current address',
      });

      await clearSentEmails(ctx.server);
      expect((await rq.get(linkOf(approval as { text: string }))).statusCode).toBe(302);

      const proof = await until(async () => (await mails()).find((sent) => sent.to === newEmail), {
        what: 'the proof sent to the new address',
      });

      return linkOf(proof as { text: string });
    };

    it('changes the address and signs nobody in when it is opened with no session', async () => {
      const { email, cookie } = await enrolled();
      const link = await proofLink(email, cookie, 'two-factor-moved@example.com');

      const proven = await rq.get(link);

      expect(proven.statusCode).toBe(302);
      // The browser is sent on to where it was going; with no sign-in, there is nothing to challenge
      const location = new URL(proven.headers.location, 'http://localhost');

      expect(location.pathname).toBe('/verified');
      expect(location.searchParams.get('twoFactorRedirect')).toBeNull();
      const challenge = cookieOf(proven, 'strapi.two_factor');

      expect(challenge === undefined || challenge === 'strapi.two_factor=').toBe(true);
      // Nothing is left to sign in with
      const made = cookieOf(proven, 'strapi.session_token');

      expect(made === undefined || made === 'strapi.session_token=').toBe(true);
      expect(proven.headers['set-auth-token']).toBeUndefined();
      // The address did change: the mailbox proved it
      expect(
        await data.db.query(USER_UID).count({ where: { email: 'two-factor-moved@example.com' } })
      ).toBe(1);
    });

    it('leaves the session of the user who opens it themselves as it is', async () => {
      const { email, cookie } = await enrolled();
      const link = await proofLink(email, cookie, 'two-factor-self@example.com');

      const proven = await rq.get(link, { headers: { Cookie: cookie } });

      expect(proven.statusCode).toBe(302);
      expect(
        new URL(proven.headers.location, 'http://localhost').searchParams.has('twoFactorRedirect')
      ).toBe(false);
      expect((await rq.get('/api/auth/get-session', { headers: { cookie } })).body).not.toBeNull();
    });
  });

  it('tells the old address, naming the masked new one, once a verified change completes', async () => {
    const { email, cookie } = await verifiedSignedUp();

    await clearSentEmails(ctx.server);
    await rq.post('/api/auth/change-email', {
      body: { newEmail: 'masked-target@example.com' },
      headers: { ...FROM_FRONT_END, Cookie: cookie },
    });

    // The current address approves first, then the new one is asked to prove it is theirs
    const approval = await until(async () => (await mails()).find((sent) => sent.to === email), {
      what: 'the approval sent to the current address',
    });

    await clearSentEmails(ctx.server);
    await rq.get(linkOf(approval as { text: string }));

    const confirmation = await until(
      async () => (await mails()).find((sent) => sent.to === 'masked-target@example.com'),
      { what: 'the confirmation sent to the new address' }
    );

    await clearSentEmails(ctx.server);

    const followed = await rq.get(linkOf(confirmation as { text: string }), {
      headers: { Cookie: cookie },
    });

    expect(followed.statusCode).toBe(302);
    // Sent once the change is committed, without holding the response: wait for it to land
    await emailsSent(1);
    expect(await mails()).toHaveLength(1);
    expect((await mails())[0].to).toBe(email);
    expect((await mails())[0].subject).toBe('Your email address was changed');
    expect((await mails())[0].text).toContain('m***@example.com');
    expect((await mails())[0].text).not.toContain('masked-target');
  });

  describe('what a mail scanner does to the links', () => {
    it('lets a reset link be fetched any number of times, and spends the token on the POST only', async () => {
      const { email } = await signedUp();

      await clearSentEmails(ctx.server);
      await rq.post('/api/auth/request-password-reset', {
        body: { email },
        headers: FROM_FRONT_END,
      });

      const mail = await until(async () => (await mails())[0], { what: 'the first email' });
      const link = linkOf(mail);
      const tokens: Array<string | null> = [];

      // A scanner, a prefetching client and the person: each GET lands on the reset page with the
      // same token, and none of them uses it up
      for (let visit = 0; visit < 3; visit += 1) {
        const visited = await rq.get(link);

        expect(visited.statusCode).toBe(302);
        tokens.push(
          new URL(visited.headers.location, 'http://localhost').searchParams.get('token')
        );
      }

      expect(tokens[0]).toEqual(expect.any(String));
      expect(new Set(tokens).size).toBe(1);

      const reset = (newPassword: string) =>
        rq.post('/api/auth/reset-password', {
          body: { token: tokens[0], newPassword },
          headers: FROM_FRONT_END,
        });

      expect((await reset(NEW_PASSWORD)).statusCode).toBe(200);
      expect((await reset(OTHER_PASSWORD)).statusCode).toBe(400);
      expect(
        (
          await rq.post('/api/auth/sign-in/email', {
            body: { email, password: NEW_PASSWORD },
            headers: FROM_FRONT_END,
          })
        ).statusCode
      ).toBe(200);
    });

    it('lets a verification link be fetched twice when the second fetch changes nothing: a scanner may open it first', async () => {
      await setSettings(ctx.server, { signUp: { requireEmailVerification: true } });
      await reloadEngine(ctx.server);

      const email = 'scanned-verify@example.com';

      expect(
        (
          await rq.post('/api/auth/sign-up/email', {
            body: { email, password: PASSWORD, name: 'Test' },
            headers: FROM_FRONT_END,
          })
        ).statusCode
      ).toBe(200);

      const mail = await until(async () => (await mails())[0], { what: 'the first email' });
      const link = linkOf(mail);
      const first = await rq.get(link);
      const second = await rq.get(link);

      expect([first.statusCode, second.statusCode]).toEqual([302, 302]);
      expect([first.headers.location, second.headers.location]).toEqual(['/verified', '/verified']);
      expect(await data.db.query(USER_UID).count({ where: { email, emailVerified: true } })).toBe(
        1
      );
    });

    it('refuses a verification link a second time once it would change something, and the link of a change of address', async () => {
      await setSettings(ctx.server, { signUp: { requireEmailVerification: true } });
      await reloadEngine(ctx.server);

      const email = 'replayed-verify@example.com';

      await clearSentEmails(ctx.server);
      expect(
        (
          await rq.post('/api/auth/sign-up/email', {
            body: { email, password: PASSWORD, name: 'Test' },
            headers: FROM_FRONT_END,
          })
        ).statusCode
      ).toBe(200);

      const link = linkOf(await until(async () => (await mails())[0], { what: 'the email' }));

      expect((await rq.get(link)).statusCode).toBe(302);

      // The address is unconfirmed again (an administrator edited the user): the old link is spent
      await data.db.query(USER_UID).update({ where: { email }, data: { emailVerified: false } });

      const replay = await rq.get(link);

      expect(replay.statusCode).toBe(401);
      expect(replay.body).toMatchObject({ code: 'INVALID_TOKEN' });
      expect(await data.db.query(USER_UID).count({ where: { email, emailVerified: false } })).toBe(
        1
      );
    });
  });

  describe('changing the email address', () => {
    /** Asks for the change, approves it from the current address, and returns the mail that goes to the new one */
    const requestChange = async (
      cookie: string,
      newEmail: string,
      sendsMail = true,
      current = ''
    ) => {
      await clearSentEmails(ctx.server);

      const res = await rq.post('/api/auth/change-email', {
        body: { newEmail },
        headers: { ...FROM_FRONT_END, Cookie: cookie },
      });

      if (sendsMail) {
        // The current address approves first, opened from its mailbox with no session
        const approval = await until(
          async () => (await mails()).find((sent) => sent.to === current),
          {
            what: `the approval sent to ${current}`,
          }
        );

        await clearSentEmails(ctx.server);
        await rq.get(linkOf(approval as { text: string }));
      }

      return {
        res,
        mail: sendsMail
          ? await until(async () => (await mails()).find((sent) => sent.to === newEmail), {
              what: `the confirmation sent to ${newEmail}`,
            })
          : undefined,
      };
    };

    const emailOf = async (email: string) => data.db.query(USER_UID).count({ where: { email } });

    it('leaves the address as it was until the link is followed, so the old one still signs in', async () => {
      const { email, cookie } = await verifiedSignedUp();
      const { res, mail } = await requestChange(cookie, 'later@example.com', true, email);

      expect(res.statusCode).toBe(200);
      expect(mail?.to).toBe('later@example.com');
      expect(await emailOf(email)).toBe(1);
      expect(await emailOf('later@example.com')).toBe(0);
      expect(
        (
          await rq.post('/api/auth/sign-in/email', {
            body: { email, password: PASSWORD },
            headers: FROM_FRONT_END,
          })
        ).statusCode
      ).toBe(200);
      expect(
        (
          await rq.post('/api/auth/sign-in/email', {
            body: { email: 'later@example.com', password: PASSWORD },
            headers: FROM_FRONT_END,
          })
        ).statusCode
      ).toBe(401);
    });

    it('changes nothing for a link whose token was tampered with, and for one that expired, and sends no notice', async () => {
      const { email, cookie } = await verifiedSignedUp();
      const { mail } = await requestChange(cookie, 'tampered@example.com', true, email);
      const link = new URL(linkOf(mail as { text: string }), 'http://localhost');
      const token = link.searchParams.get('token') as string;

      // From here on, every mail that lands is one a visit sent
      await clearSentEmails(ctx.server);
      const [header, payload, signature] = token.split('.');
      // The first character of the signature carries all its six bits, unlike the last
      const forged = [
        header,
        payload,
        `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`,
      ].join('.');

      const tokenFor = (newEmail: string, expiresIn: number, user = email) =>
        changeEmailToken(ctx.server, { secret: TEST_SECRET, user, newEmail, expiresIn });
      const expired = await tokenFor('expired@example.com', -60);

      for (const [name, bad] of [
        ['tampered', forged],
        ['expired', expired],
      ]) {
        const url = new URL(link);

        url.searchParams.set('token', bad);

        const res = await rq.get(`${url.pathname}${url.search}`, { headers: { Cookie: cookie } });

        expect({
          name,
          error: /error=/.test(res.headers.location ?? '') || res.statusCode >= 400,
        }).toEqual({
          name,
          error: true,
        });
      }

      expect(await emailOf(email)).toBe(1);
      expect(await emailOf('tampered@example.com')).toBe(0);
      expect(await emailOf('expired@example.com')).toBe(0);

      // The real link still works. The list was emptied before the refused visits, so a notice one
      // of them sent would be in it ahead of this one (in practice mail goes out in the order asked)
      expect(
        (await rq.get(linkOf(mail as { text: string }), { headers: { Cookie: cookie } })).statusCode
      ).toBe(302);
      await until(
        async () =>
          (await mails()).some((sent) => sent.subject === 'Your email address was changed'),
        { what: 'the notice of the change' }
      );
      expect((await mails()).map((sent) => sent.subject)).toEqual([
        'Your email address was changed',
      ]);

      // Control: a token made the same way with time left on it is taken, so the refusal of the
      // expired one was for its expiry and not for the way it was built
      const other = await verifiedSignedUp();
      const fresh = await tokenFor('control@example.com', 3600, other.email);
      const followed = await rq.get(
        `${link.pathname}?${new URLSearchParams({ token: fresh, callbackURL: '/' })}`,
        { headers: { Cookie: other.cookie } }
      );

      expect(followed.statusCode).toBe(302);
      expect(await emailOf('control@example.com')).toBe(1);
    });

    it('answers 200 to a change to an address another user holds, changes nothing and sends nothing to it', async () => {
      const mine = await verifiedSignedUp();
      const theirs = await verifiedSignedUp();

      const { res } = await requestChange(mine.cookie, theirs.email, false);

      // The answer is the one a free address gets, so the endpoint does not say which exist
      expect(res.statusCode).toBe(200);
      expect(await emailOf(mine.email)).toBe(1);
      expect(await emailOf(theirs.email)).toBe(1);

      // The list was emptied by the request above: a change let through afterwards is the first
      // mail there is, and a mail the held address had been sent would have come before it
      const { mail } = await requestChange(
        mine.cookie,
        'free-address@example.com',
        true,
        mine.email
      );

      expect((await mails()).map((sent) => sent.to)).toEqual(['free-address@example.com']);
      expect(mail?.to).toBe('free-address@example.com');
    });

    it('does nothing the second time the same link is followed', async () => {
      const { email, cookie } = await verifiedSignedUp();
      const { mail } = await requestChange(cookie, 'once@example.com', true, email);
      const link = linkOf(mail as { text: string });
      const notices = async () =>
        (await mails()).filter((sent) => sent.subject === 'Your email address was changed');

      expect((await rq.get(link, { headers: { Cookie: cookie } })).statusCode).toBe(302);
      await until(async () => (await notices()).length === 1, { what: 'the notice of the change' });
      await clearSentEmails(ctx.server);

      await rq.get(link, { headers: { Cookie: cookie } });

      expect(await emailOf('once@example.com')).toBe(1);

      // The list is empty, so a notice the second visit sent would be in it ahead of the reset
      // mail below (in practice mail goes out in the order it was asked for)
      await rq.post('/api/auth/request-password-reset', {
        body: { email: 'once@example.com' },
        headers: FROM_FRONT_END,
      });
      await until(
        async () => (await mails()).some((sent) => sent.subject === 'Reset your password'),
        {
          what: 'the reset email',
        }
      );
      expect(await notices()).toHaveLength(0);
      expect(await emailOf(email)).toBe(0);
    });
  });
});
