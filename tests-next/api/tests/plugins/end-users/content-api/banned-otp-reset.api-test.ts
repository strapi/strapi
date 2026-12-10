/**
 * A banned user can't reset their password through the email OTP or phone number plugins either:
 * the redeem is refused before anything changes, and the code is not sent to them. The request is
 * answered as for any address. Both plugins are the project's to opt into, so this app installs
 * them from its plugin config the way a project does (`server/banned-otp-plugins.js`).
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createClient, type Client, type TestApp } from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD as PASSWORD } from '../utils/constants';
import { clearSentEmails, emailsAfter, setupEndUsersApp } from '../utils/setup-end-users-app';

const USER_UID = 'plugin::end-users.user';
const VERIFICATION_UID = 'plugin::end-users.verification';
// What `server/banned-otp-plugins.js` makes the email OTP generate
const CODE = '123456';
const PHONE = '+15550100';
// Built at run time: a literal password in the source trips secret scanning
const NEW_PASSWORD = `${Date.now().toString(36)}-Nn3!x`;

describe('end-users: a banned user and the email OTP and phone number resets', () => {
  let ctx: TestApp;
  let rq: Client;

  const FROM_FRONT_END = { Origin: TEST_ORIGIN };

  const phoneCodes = () =>
    runInServer<Array<{ phoneNumber: string; code: string }>>(
      ctx.server,
      'banned-otp-plugins',
      'phoneCodes'
    );

  const signedUp = async (email: string) => {
    const res = await rq.post('/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Otp' },
      headers: FROM_FRONT_END,
    });

    expect(res.status).toBe(200);

    return res.body.user.id as string;
  };

  const setBanned = (documentId: string, banned: boolean) =>
    documents(ctx.server, USER_UID, 'update', { documentId, data: { banned, banReason: 'spam' } });

  // As the old file did, from the front end: these servers check the origin of a request
  const signIn = (email: string, password: string) =>
    rq.post('/api/auth/sign-in/email', { body: { email, password }, headers: FROM_FRONT_END });

  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-banned-otp-reset',
      pluginConfig: { trustedOrigins: [TEST_ORIGIN] },
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/banned-otp-plugins.js'));
      },
    });
    rq = createClient(ctx.server);
  });

  afterAll(stopAllServers);

  it('refuses the email OTP redeem of a banned user before the password changes, and sends them no code', async () => {
    const email = 'otp-banned@example.com';
    const documentId = await signedUp(email);

    await clearSentEmails(ctx.server);

    // A code asked for before the ban: the ban lands while it is still good
    const asked = await rq.post('/api/auth/email-otp/request-password-reset', {
      body: { email },
      headers: FROM_FRONT_END,
    });

    expect(asked.status).toBe(200);
    expect((await emailsAfter(ctx.server, 1)).map((sent) => sent.to)).toEqual([email]);

    await setBanned(documentId, true);

    const refused = await rq.post('/api/auth/email-otp/reset-password', {
      body: { email, otp: CODE, password: NEW_PASSWORD },
      headers: FROM_FRONT_END,
    });

    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('BANNED_USER');
    // Refused before the code was spent
    expect(
      await queryDb(ctx.server, VERIFICATION_UID, 'count', {
        where: { identifier: `forget-password-otp-${email}` },
      })
    ).toBe(1);

    // No new code to a banned address, and the answer is the one an unknown address gets. The same
    // request for a user who is not banned is mailed, so the mail below is the only one
    await signedUp('otp-active@example.com');
    await clearSentEmails(ctx.server);

    const again = await rq.post('/api/auth/email-otp/request-password-reset', {
      body: { email },
      headers: FROM_FRONT_END,
    });
    const unknown = await rq.post('/api/auth/email-otp/request-password-reset', {
      body: { email: 'otp-nobody@example.com' },
      headers: FROM_FRONT_END,
    });
    const legacy = await rq.post('/api/auth/forget-password/email-otp', {
      body: { email },
      headers: FROM_FRONT_END,
    });

    expect(again.status).toBe(200);
    expect(again.body).toEqual(unknown.body);
    expect(legacy.status).toBe(200);

    await rq.post('/api/auth/email-otp/request-password-reset', {
      body: { email: 'otp-active@example.com' },
      headers: FROM_FRONT_END,
    });

    expect((await emailsAfter(ctx.server, 1)).map((sent) => sent.to)).toEqual([
      'otp-active@example.com',
    ]);

    // Unbanned, the old password still works and the new one does not
    await setBanned(documentId, false);

    expect((await signIn(email, PASSWORD)).status).toBe(200);
    expect((await signIn(email, NEW_PASSWORD)).status).toBe(401);
  });

  it('refuses the phone number redeem of a banned user before the password changes, and sends them no code', async () => {
    const email = 'phone-banned@example.com';
    const documentId = await signedUp(email);

    await documents(ctx.server, USER_UID, 'update', { documentId, data: { phoneNumber: PHONE } });

    const asked = await rq.post('/api/auth/phone-number/request-password-reset', {
      body: { phoneNumber: PHONE },
      headers: FROM_FRONT_END,
    });

    expect(asked.status).toBe(200);

    // The code is sent after the answer, like an email
    const [{ code }] = await vi.waitFor(
      async () => {
        const codes = await phoneCodes();

        expect(codes).toHaveLength(1);

        return codes;
      },
      { timeout: 5000, interval: 20 }
    );

    await setBanned(documentId, true);

    const refused = await rq.post('/api/auth/phone-number/reset-password', {
      body: { phoneNumber: PHONE, otp: code, newPassword: NEW_PASSWORD },
      headers: FROM_FRONT_END,
    });

    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('BANNED_USER');

    // No new code to a banned number, and the answer is the one an unknown number gets
    const again = await rq.post('/api/auth/phone-number/request-password-reset', {
      body: { phoneNumber: PHONE },
      headers: FROM_FRONT_END,
    });
    const unknown = await rq.post('/api/auth/phone-number/request-password-reset', {
      body: { phoneNumber: '+15550199' },
      headers: FROM_FRONT_END,
    });

    expect(again.body).toEqual(unknown.body);

    // The code is sent after the answer, so a code that was wrongly sent would come late: a number
    // that is not banned is asked for last, and once its code is in, every code sent is known
    const activeId = await signedUp('phone-active@example.com');

    await documents(ctx.server, USER_UID, 'update', {
      documentId: activeId,
      data: { phoneNumber: '+15550177' },
    });
    await rq.post('/api/auth/phone-number/request-password-reset', {
      body: { phoneNumber: '+15550177' },
      headers: FROM_FRONT_END,
    });
    await vi.waitFor(async () => expect(await phoneCodes()).toHaveLength(2), {
      timeout: 5000,
      interval: 20,
    });

    expect((await phoneCodes()).map(({ phoneNumber }) => phoneNumber)).toEqual([
      PHONE,
      '+15550177',
    ]);

    await setBanned(documentId, false);

    expect((await signIn(email, PASSWORD)).status).toBe(200);
    expect((await signIn(email, NEW_PASSWORD)).status).toBe(401);
  });
});
