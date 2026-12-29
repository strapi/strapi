import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../helpers';
import {
  bearerFor,
  createRequest,
  createUser,
  MFA_MODEL,
  readUserState,
  requestStepUp,
  resetSharedMfaState,
  role,
  setServerConfig,
  setupMfaApp,
  superAdminLoginInfo,
  superAdminSession,
  totpFor,
  user as seededUser,
  waitForNextTotpStep,
  withStepUp,
  type LegacyRequest,
  type StepUpProof,
} from './utils/mfa';
import { getServerConfig } from './utils/sessions';

const RP_ID = 'localhost';
const ORIGIN = 'http://localhost:1337';

const base64url = (value: string): string => Buffer.from(value, 'utf8').toString('base64url');

describe('Admin MFA passkeys', { timeout: 300_000 }, () => {
  let ctx: TestApp;
  /** Anonymous requests: `createRequest({ strapi })` of the old suite. */
  const http = () => createRequest(ctx.server);

  let rq: LegacyRequest; // super admin, authenticated
  /** The super admin's login, for the step-ups it spends. */
  let superHeaders: Record<string, string>;
  /** A super admin step-up: it has no factor, so its password. */
  const superStepUp = (action: string, subjectId?: number) =>
    withStepUp(
      ctx.server,
      superHeaders,
      action,
      { method: 'password', password: superAdminLoginInfo.password },
      { subjectId }
    );
  let editor: { id: number; email: string };
  const editorPassword = 'Password123';
  let editorRecoveryCodes: string[] = [];
  let editorSecret: string;
  let superAdminId: number;

  const nextRecoveryCode = () => {
    const code = editorRecoveryCodes.shift();
    if (!code) throw new Error('test budget of recovery codes exhausted');
    return code;
  };

  /** A session minted for the enrolled editor, without a challenge. */
  const editorBearer = () => bearerFor(ctx.server, editor.email);

  /** On a fresh login unless `headers` names one: a step-up is spent on the login that took it. */
  const editorRq = async (
    url: string,
    method: string,
    body?: Record<string, unknown>,
    headers?: Record<string, string>
  ) => http()({ url: `/admin${url}`, method, body, headers: headers ?? (await editorBearer()) });

  /** A login of the editor with a step-up for `action` from `proof`. */
  const editorStepUp = async (action: string, proof: string) =>
    withStepUp(ctx.server, await editorBearer(), action, proof);

  const loginEditor = () =>
    http().post('/admin/login', {
      body: { email: editor.email, password: editorPassword },
    });

  const putSettings = (body: Record<string, unknown>, headers?: Record<string, string>) =>
    rq({ url: '/admin/security-settings', method: 'PUT', body, headers });

  /** Turning passkeys off is a downgrade: a step-up, then the save. */
  const turnPasskeysOff = async () =>
    putSettings({ passkeys: { enabled: false } }, await superStepUp('security-settings.downgrade'));

  const passkeyRows = (userId: number | string) =>
    queryDb<any[]>(ctx.server, MFA_MODEL.factor, 'findMany', {
      where: { userId: Number(userId), type: 'passkey' },
    });

  /** A stored credential, inserted directly: registering one for real needs an authenticator. */
  const seedPasskey = (userId: number | string, index: number) =>
    queryDb<any>(ctx.server, MFA_MODEL.factor, 'create', {
      data: {
        userId: Number(userId),
        type: 'passkey',
        status: 'active',
        credentialId: `seeded-credential-${userId}-${index}`,
        publicKey: 'AQIDBA',
        counter: 0,
        transports: 'internal',
        name: `Seeded ${index}`,
        lastUsedAt: null,
      },
    });

  beforeAll(async () => {
    ctx = await setupMfaApp({
      name: 'admin-mfa-passkeys',
      // The relying party the ceremonies run against, set the way a deployment whose admin URL
      // is not a valid relying-party id has to set it. One test below clears it again.
      scaffold: (app) =>
        scaffoldConfig(app, 'admin', {
          auth: { mfa: { webauthn: { rpId: RP_ID, origins: [ORIGIN] } } },
        }),
      seed: {
        adminRoles: [role('mfa-passkeys-editor')],
        adminUsers: [
          seededUser('mfa-passkeys-editor@strapi.io', editorPassword, ['mfa-passkeys-editor']),
        ],
      },
    });
    ({ rq, headers: superHeaders } = await superAdminSession(ctx.server));

    const me = await rq({ url: '/admin/users/me', method: 'GET' });
    superAdminId = me.body.data.id;

    await resetSharedMfaState(ctx.server, { userIds: [superAdminId] });

    [, editor] = ctx.seeded.adminUsers;

    // Enrol the editor over HTTP; keep the secret and the recovery codes for later gates.
    const headers = await editorBearer();
    // No factor yet, so the step-up is the password
    const enrol = await http().post('/admin/mfa/enrol', {
      headers: await withStepUp(ctx.server, headers, 'mfa.enrol', {
        method: 'password',
        password: editorPassword,
      }),
    });
    expect(enrol.statusCode).toBe(200);
    editorSecret = enrol.body.data.secret;
    const verify = await http().post('/admin/mfa/enrol/verify', {
      body: { code: totpFor(editorSecret) },
      headers,
    });
    expect(verify.statusCode).toBe(200);
    editorRecoveryCodes = verify.body.data.recoveryCodes;
    expect(editorRecoveryCodes).toHaveLength(10);
  });

  afterAll(stopAllServers);

  test('defaults: passkeys enabled', async () => {
    const res = await rq({ url: '/admin/security-settings', method: 'GET' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.passkeys).toEqual({ enabled: true });
  });

  test('/mfa/me reports passkeysEnabled', async () => {
    const res = await editorRq('/mfa/me', 'GET');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.passkeysEnabled).toBe(true);
  });

  test('every passkey route 404s while the future flag is off, whatever the body', async () => {
    // The routes are registered with the flag on; each one also checks it on every request
    await setServerConfig(ctx.server, 'features.future.unstableAdminMfa', false);
    try {
      const headers = await editorBearer();
      const authenticated = [
        ['POST', '/admin/mfa/passkeys/options', { nonsense: true }],
        ['POST', '/admin/mfa/passkeys', {}],
        ['GET', '/admin/mfa/passkeys', undefined],
        ['POST', '/admin/mfa/passkeys/remove', { id: '1' }],
      ] as const;

      for (const [method, url, body] of authenticated) {
        const res = await http()({ url, method, body, headers });
        // 404, not 400: the flag is checked before body validation, so a malformed body and a
        // well-formed one are indistinguishable.
        expect(res.statusCode).toBe(404);
      }

      const administratorPasskeysUrl = `/admin/mfa/users/${editor.id}/passkeys`;
      expect((await rq({ url: administratorPasskeysUrl, method: 'GET' })).statusCode).toBe(404);
      expect(
        (
          await rq({
            url: `${administratorPasskeysUrl}/remove`,
            method: 'POST',
            body: {},
          })
        ).statusCode
      ).toBe(404);

      const options = await http().post('/admin/login/mfa/webauthn/options', {
        body: { nonsense: true },
      });
      expect(options.statusCode).toBe(404);
      const verify = await http().post('/admin/login/mfa/webauthn', {
        body: {},
      });
      expect(verify.statusCode).toBe(404);
    } finally {
      await setServerConfig(ctx.server, 'features.future.unstableAdminMfa', true);
    }
  });

  test('a caller with no factor cannot register a passkey', async () => {
    // The super admin is unenrolled after the reset.
    const res = await rq({ url: '/admin/mfa/passkeys/options', method: 'POST', body: {} });

    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.body)).toContain(
      'Set up two-factor authentication before adding a passkey.'
    );
  });

  test('an enrolled account cannot step up with its password, and the refusal spends no attempt', async () => {
    // The account-scoped throttle counts on the `failedAttempts` column of the user's
    // `admin::mfa-user-state` row, and a wrong code also writes a `challenge_failed` notice. A
    // password-only step-up would be the stolen session plus the password the second factor
    // exists to back up, so it is refused before anything is checked, and neither may move.
    const countChallengeFailures = async () => ({
      notices: await queryDb(ctx.server, MFA_MODEL.event, 'count', {
        where: { userId: editor.id, type: 'challenge_failed' },
      }),
      counted: Number((await readUserState(ctx.server, editor.id))?.failedAttempts ?? 0),
    });

    const before = await countChallengeFailures();

    const res = await requestStepUp(ctx.server, await editorBearer(), 'mfa.passkeys.add', {
      method: 'password',
      password: editorPassword,
    });

    expect(res.statusCode).toBe(400);
    expect(res.body.error.details).toEqual({ code: 'MFA_REAUTH_METHOD_NOT_ALLOWED' });
    expect(await countChallengeFailures()).toEqual(before);
  });

  test('without a step-up no ceremony is issued, and inline credentials are refused', async () => {
    const bare = await editorRq('/mfa/passkeys/options', 'POST', {});
    expect(bare.statusCode).toBe(400);
    expect(bare.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });

    const inline = await editorRq('/mfa/passkeys/options', 'POST', {
      password: editorPassword,
      code: '123456',
    });
    expect(inline.statusCode).toBe(400);
    expect((await readUserState(ctx.server, editor.id))?.passkeyRegistrationChallenge ?? null).toBe(
      null
    );
  });

  test('a wrong code is refused by the step-up', async () => {
    const res = await requestStepUp(ctx.server, await editorBearer(), 'mfa.passkeys.add', '000000');

    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.body)).toContain('Invalid code');
  });

  test('a step-up with a live factor buys a real ceremony, whose consume then rejects a junk response', async () => {
    await waitForNextTotpStep();
    const headers = await editorStepUp('mfa.passkeys.add', totpFor(editorSecret));
    const options = await editorRq('/mfa/passkeys/options', 'POST', {}, headers);

    expect(options.statusCode).toBe(200);
    expect(options.body.data.rp).toEqual({ id: RP_ID, name: 'Strapi' });
    expect(typeof options.body.data.challenge).toBe('string');
    expect(options.body.data.authenticatorSelection).toMatchObject({
      residentKey: 'preferred',
      userVerification: 'preferred',
    });

    // The challenge really is stored against the user, and never leaves as anything else.
    const state = await readUserState(ctx.server, editor.id);
    expect(state.passkeyRegistrationChallenge).toBe(options.body.data.challenge);

    // A structurally plausible response carrying the real challenge gets past the consume and
    // fails at verification -- one generic message, and the ceremony is spent either way.
    const registration = {
      id: 'api-suite-credential',
      rawId: 'api-suite-credential',
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: base64url(
          JSON.stringify({
            type: 'webauthn.create',
            challenge: options.body.data.challenge,
            origin: ORIGIN,
          })
        ),
        attestationObject: base64url('not-a-real-attestation'),
      },
    };

    const register = await editorRq(
      '/mfa/passkeys',
      'POST',
      { name: 'API suite key', registration },
      headers
    );

    expect(register.statusCode).toBe(400);
    expect(JSON.stringify(register.body)).toContain('That passkey could not be verified.');
    expect(await passkeyRows(editor.id)).toHaveLength(0);

    // The register route spent the step-up, so the same token buys nothing more
    const replay = await editorRq(
      '/mfa/passkeys',
      'POST',
      { name: 'API suite key', registration },
      headers
    );
    expect(replay.statusCode).toBe(403);
    expect(replay.body.error.details).toEqual({ code: 'MFA_REAUTH_INVALID' });
  });

  test.each([
    ['', 400],
    ['   ', 400],
    ['x'.repeat(51), 400],
  ])('the name %j is rejected', async (name, status) => {
    const res = await editorRq('/mfa/passkeys', 'POST', {
      name,
      registration: { id: 'x', response: {} },
    });
    expect(res.statusCode).toBe(status);
  });

  test('the cap is refused with the limit named', async () => {
    for (let i = 0; i < 10; i += 1) {
      await seedPasskey(editor.id, i);
    }

    await waitForNextTotpStep();
    const headers = await editorStepUp('mfa.passkeys.add', totpFor(editorSecret));
    const res = await editorRq('/mfa/passkeys/options', 'POST', {}, headers);

    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.body)).toContain('You can register at most 10 passkeys.');
  });

  test('the list carries four fields and nothing else', async () => {
    const res = await editorRq('/mfa/passkeys', 'GET');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(10);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(
      ['createdAt', 'id', 'lastUsedAt', 'name'].sort()
    );
    const serialised = JSON.stringify(res.body);
    expect(serialised).not.toContain('AQIDBA');
    expect(serialised).not.toContain('seeded-credential');
  });

  test('the challenge response names the factors the account can answer with', async () => {
    const res = await loginEditor();
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      mfaRequired: true,
      factors: { totp: true, passkey: true, recoveryCode: true },
    });
    expect(res.body.data).not.toHaveProperty('passkeyAvailable');
  });

  /** Removing a credential takes a step-up, exactly as registering one does. */
  test("removing a passkey: a step-up, a non-numeric id, a foreign row and the caller's own", async () => {
    const remove = async (id: string) =>
      editorRq(
        '/mfa/passkeys/remove',
        'POST',
        { id },
        await editorStepUp('mfa.passkeys.remove', nextRecoveryCode())
      );

    const mine = (await passkeyRows(editor.id))[0];

    // A session alone is not enough.
    const noStepUp = await editorRq('/mfa/passkeys/remove', 'POST', { id: String(mine.id) });
    expect(noStepUp.statusCode).toBe(400);
    expect(noStepUp.body.error.details).toEqual({ code: 'MFA_REAUTH_REQUIRED' });
    expect(await passkeyRows(editor.id)).toHaveLength(10);

    // Refused by the body check, before any step-up would be spent
    const malformed = await editorRq('/mfa/passkeys/remove', 'POST', { id: 'not-a-number' });
    expect(malformed.statusCode).toBe(400);

    const foreignRow = await seedPasskey(superAdminId, 99);
    const foreign = await remove(String(foreignRow.id));
    // Ownership, not just existence: the row is real, it is simply not the caller's.
    expect(foreign.statusCode).toBe(404);
    expect(await passkeyRows(superAdminId)).toHaveLength(1);
    // A passkey is a factor: left behind, it would enrol the super admin, who has no authenticator
    // app, and the later tests rely on it stepping up with the password alone
    await queryDb(ctx.server, MFA_MODEL.factor, 'deleteMany', { where: { id: foreignRow.id } });

    const deleted = await remove(String(mine.id));
    expect(deleted.statusCode).toBe(204);
    expect(deleted.body).toEqual({});
    expect(await passkeyRows(editor.id)).toHaveLength(9);
  });

  test('the administrator routes are gated by the users permissions, and 404 an unknown user', async () => {
    const asAdmin = await rq({ url: `/admin/mfa/users/${editor.id}/passkeys`, method: 'GET' });
    expect(asAdmin.statusCode).toBe(200);
    expect(asAdmin.body.data).toEqual({ count: 9 });

    const unknown = await rq({ url: '/admin/mfa/users/999999/passkeys', method: 'GET' });
    expect(unknown.statusCode).toBe(404);

    // The editor's role holds neither users.read nor users.update.
    const readAsEditor = await editorRq(`/mfa/users/${editor.id}/passkeys`, 'GET');
    expect(readAsEditor.statusCode).toBe(403);
    const deleteAsEditor = await editorRq(`/mfa/users/${superAdminId}/passkeys/remove`, 'POST', {});
    expect(deleteAsEditor.statusCode).toBe(403);

    // Administrator recovery is for another account: on their own, the profile is the way
    const self = await rq({
      url: `/admin/mfa/users/${superAdminId}/passkeys/remove`,
      method: 'POST',
      body: {},
    });
    expect(self.statusCode).toBe(400);
    expect(JSON.stringify(self.body)).toContain('remove your own passkeys');

    const unknownDelete = await rq({
      url: '/admin/mfa/users/999999/passkeys/remove',
      method: 'POST',
      body: {},
    });
    expect(unknownDelete.statusCode).toBe(404);

    // The acting administrator steps up: the super admin here has no second factor, so with the
    // password, and nothing is removed without it.
    const bare = await rq({ url: `/admin/mfa/users/${editor.id}/passkeys/remove`, method: 'POST' });
    expect(bare.statusCode).toBe(400);
    expect(bare.body.error.details.code).toBe('MFA_REAUTH_REQUIRED');
    expect(await passkeyRows(editor.id)).not.toHaveLength(0);

    // A step-up names its subject: one for another user removes nothing here
    const forSomeoneElse = await rq({
      url: `/admin/mfa/users/${editor.id}/passkeys/remove`,
      method: 'POST',
      headers: await superStepUp('mfa.users.passkeys.remove', 999999),
    });
    expect(forSomeoneElse.statusCode).toBe(403);
    expect(forSomeoneElse.body.error.details.code).toBe('MFA_REAUTH_INVALID');
    expect(await passkeyRows(editor.id)).not.toHaveLength(0);

    const removed = await rq({
      url: `/admin/mfa/users/${editor.id}/passkeys/remove`,
      method: 'POST',
      headers: await superStepUp('mfa.users.passkeys.remove', editor.id),
    });
    expect(removed.statusCode).toBe(204);
    expect(removed.body).toEqual({});
    expect(await passkeyRows(editor.id)).toHaveLength(0);

    // And the notice the removal recorded is on the target's feed, not the administrator's.
    const notices = await editorRq('/mfa/notices', 'GET');
    expect(notices.body.data.some((notice: any) => notice.type === 'passkey_removed')).toBe(true);
  });

  test('the login ceremony refuses an unusable challenge token, and a challenge with no passkeys', async () => {
    const bogus = await http().post('/admin/login/mfa/webauthn/options', {
      body: { challengeToken: 'f'.repeat(64) },
    });
    expect(bogus.statusCode).toBe(400);
    expect(JSON.stringify(bogus.body)).toContain('Could not verify that passkey.');

    const challenge = await loginEditor();
    const noRows = await http().post('/admin/login/mfa/webauthn/options', {
      body: { challengeToken: challenge.body.data.challengeToken },
    });
    // The editor holds no passkey any more, and the message is the same one.
    expect(noRows.statusCode).toBe(400);
    expect(JSON.stringify(noRows.body)).toContain('Could not verify that passkey.');

    const junk = await http().post('/admin/login/mfa/webauthn', {
      body: {
        challengeToken: challenge.body.data.challengeToken,
        assertion: { id: 'nope', response: {} },
      },
    });
    expect(junk.statusCode).toBe(400);
    expect(JSON.stringify(junk.body)).toContain('Could not verify that passkey.');
  });

  test('with no rpId configured the authenticated route names the config key and the login route does not', async () => {
    await seedPasskey(editor.id, 500);
    const challenge = await loginEditor();
    // Without the override the relying party comes from `admin.absoluteUrl`. This app runs in
    // development on 127.0.0.1, so that URL names `localhost`, a valid relying party. A server
    // bound to `HOST=0.0.0.0` in production, which every `create-strapi-app` template writes,
    // gets an IP literal there instead: the deployment this test is about.
    const absoluteUrl = await getServerConfig<string>(ctx.server, 'admin.absoluteUrl');
    await setServerConfig(ctx.server, 'admin.absoluteUrl', 'http://0.0.0.0:1337/admin');
    await setServerConfig(ctx.server, 'admin.auth.mfa.webauthn.rpId', undefined);
    await setServerConfig(ctx.server, 'admin.auth.mfa.webauthn.origins', undefined);

    try {
      await waitForNextTotpStep();
      const authenticated = await editorRq(
        '/mfa/passkeys/options',
        'POST',
        {},
        await editorStepUp('mfa.passkeys.add', totpFor(editorSecret))
      );
      expect(authenticated.statusCode).toBe(400);
      expect(JSON.stringify(authenticated.body)).toContain(
        'Passkeys are not configured for this deployment. Set admin.auth.mfa.webauthn.rpId.'
      );

      const login = await http().post('/admin/login/mfa/webauthn/options', {
        body: { challengeToken: challenge.body.data.challengeToken },
      });
      expect(login.statusCode).toBe(400);
      // Deployment information is not something the holder of a challenge token gets to learn.
      expect(JSON.stringify(login.body)).toContain('Could not verify that passkey.');
      expect(JSON.stringify(login.body)).not.toContain('admin.auth.mfa.webauthn.rpId');
    } finally {
      await setServerConfig(ctx.server, 'admin.absoluteUrl', absoluteUrl);
      await setServerConfig(ctx.server, 'admin.auth.mfa.webauthn.rpId', RP_ID);
      await setServerConfig(ctx.server, 'admin.auth.mfa.webauthn.origins', [ORIGIN]);
    }
  });

  test('the settings round-trip: turning passkeys off takes a step-up and keeps every row', async () => {
    // Another account's passkey too, not the super admin's: a passkey is a factor, and would make
    // the acting super admin enrolled and refuse its password step-up
    const bystander = await createUser(
      ctx.server,
      'mfa-passkeys-bystander@strapi.io',
      'Password123',
      ['mfa-passkeys-editor']
    );
    await seedPasskey(editor.id, 600);
    await seedPasskey(bystander.id, 601);
    const editorKept = (await passkeyRows(editor.id)).length;
    const stored = await queryDb<number>(ctx.server, MFA_MODEL.factor, 'count', {
      where: { type: 'passkey' },
    });

    // What turning them off would affect: the bystander's passkey is its only factor
    const impact = await rq({ url: '/admin/security-settings/passkeys-impact', method: 'GET' });
    expect(impact.statusCode).toBe(200);
    expect(impact.body.data).toEqual({ count: stored, passkeyOnlyUsers: 1 });

    const noStepUp = await putSettings({ passkeys: { enabled: false } });
    expect(noStepUp.statusCode).toBe(400);
    expect(noStepUp.body.error.details.code).toBe('MFA_REAUTH_REQUIRED');
    // And it must not say the operator is lowering two-factor requirements.
    expect(JSON.stringify(noStepUp.body)).not.toContain('lower two-factor');

    const off = await turnPasskeysOff();
    expect(off.statusCode).toBe(200);
    expect(off.body.data.passkeys).toEqual({ enabled: false });
    // Kept, not deleted
    expect(await passkeyRows(editor.id)).toHaveLength(editorKept);
    expect(await passkeyRows(bystander.id)).toHaveLength(1);

    // The bystander is still enrolled: its login challenges, and only a recovery code can answer
    const bystanderLogin = await http().post('/admin/login', {
      body: { email: bystander.email, password: 'Password123' },
    });
    expect(bystanderLogin.body.data).toMatchObject({
      mfaRequired: true,
      factors: { totp: false, passkey: false },
    });
    expect((await rq({ url: `/admin/users/${bystander.id}`, method: 'DELETE' })).statusCode).toBe(
      200
    );

    // While off: the list reads empty, the challenge stops offering the passkey path, and the
    // administrator count and /mfa/me still count the kept rows
    expect((await editorRq('/mfa/passkeys', 'GET')).body.data).toEqual([]);
    expect(
      (await rq({ url: `/admin/mfa/users/${editor.id}/passkeys`, method: 'GET' })).body.data
    ).toEqual({ count: editorKept });
    expect((await loginEditor()).body.data.factors).toEqual({
      totp: true,
      passkey: false,
      recoveryCode: true,
    });
    const me = (await editorRq('/mfa/me', 'GET')).body.data;
    expect(me.passkeysEnabled).toBe(false);
    expect(me.factors).toMatchObject({ passkeys: editorKept, passkeysUsable: false });

    const registering = await editorRq('/mfa/passkeys/options', 'POST', {});
    expect(registering.statusCode).toBe(400);
    expect(JSON.stringify(registering.body)).toContain('Passkeys are disabled');

    // With passkeys off the authenticator app is the editor's only usable factor: refused before
    // any step-up is spent
    const removingApp = await editorRq('/mfa/totp/remove', 'POST', {});
    expect(removingApp.statusCode).toBe(400);
    expect(removingApp.body.error.details.code).toBe('MFA_TOTP_ONLY_USABLE_FACTOR');

    // Turning them back on needs nothing: the kept passkey is offered again
    const on = await putSettings({ passkeys: { enabled: true } });
    expect(on.statusCode).toBe(200);
    expect(on.body.data.passkeys).toEqual({ enabled: true });
    expect((await loginEditor()).body.data.factors).toMatchObject({ passkey: true });
    expect((await editorRq('/mfa/passkeys', 'GET')).body.data).toHaveLength(editorKept);

    // Removing a credential is never the dangerous direction for the account, so both delete
    // routes keep working while the policy is off
    expect((await turnPasskeysOff()).statusCode).toBe(200);
    const [kept] = await passkeyRows(editor.id);
    const selfDeleteWhileOff = await editorRq(
      '/mfa/passkeys/remove',
      'POST',
      { id: String(kept.id) },
      await editorStepUp('mfa.passkeys.remove', nextRecoveryCode())
    );
    expect(selfDeleteWhileOff.statusCode).toBe(204);
    expect(selfDeleteWhileOff.body).toEqual({});
    expect(await passkeyRows(editor.id)).toHaveLength(editorKept - 1);

    await seedPasskey(editor.id, 801);
    const adminDeleteWhileOff = await rq({
      url: `/admin/mfa/users/${editor.id}/passkeys/remove`,
      method: 'POST',
      headers: await superStepUp('mfa.users.passkeys.remove', editor.id),
    });
    expect(adminDeleteWhileOff.statusCode).toBe(204);
    expect(adminDeleteWhileOff.body).toEqual({});
    expect(await passkeyRows(editor.id)).toHaveLength(0);

    expect((await putSettings({ passkeys: { enabled: true } })).statusCode).toBe(200);
  });

  test('removing the authenticator app keeps the passkeys; removing the last passkey then disables', async () => {
    const owner = await createUser(ctx.server, 'mfa-passkeys-owner@strapi.io', 'Password123', [
      'mfa-passkeys-editor',
    ]);
    const headers = await bearerFor(ctx.server, owner.email);
    const ownerRq = async (
      url: string,
      body: Record<string, unknown>,
      action?: string,
      proof?: StepUpProof
    ) =>
      http()({
        url: `/admin${url}`,
        method: 'POST',
        body,
        headers: action && proof ? await withStepUp(ctx.server, headers, action, proof) : headers,
      });
    const enrol = await ownerRq('/mfa/enrol', {}, 'mfa.enrol', {
      method: 'password',
      password: 'Password123',
    });
    const secret = enrol.body.data.secret;
    const verify = await ownerRq('/mfa/enrol/verify', { code: totpFor(secret) });
    const codes: string[] = verify.body.data.recoveryCodes;
    const passkey = await seedPasskey(owner.id, 900);
    await waitForNextTotpStep();

    const removed = await ownerRq('/mfa/totp/remove', {}, 'mfa.totp.remove', totpFor(secret));
    expect(removed.statusCode).toBe(204);
    const factors = await queryDb<any[]>(ctx.server, MFA_MODEL.factor, 'findMany', {
      where: { userId: owner.id },
    });
    expect(factors.map((row) => row.type)).toEqual(['passkey']);

    // Still enrolled, through the passkey; the codes stay
    const login = await http().post('/admin/login', {
      body: { email: owner.email, password: 'Password123' },
    });
    expect(login.body.data).toMatchObject({
      mfaRequired: true,
      factors: { totp: false, passkey: true, recoveryCode: true },
    });
    const me = await http()({ url: '/admin/mfa/me', method: 'GET', headers });
    expect(me.body.data).toMatchObject({ enabled: true, recoveryCodesRemaining: 10 });
    expect(me.body.data.factors.totp).toBeNull();

    // The last factor going is a disable: the recovery codes go with it
    // Its only factor now is a passkey this suite cannot sign with: a recovery code steps up
    const last = await ownerRq(
      '/mfa/passkeys/remove',
      { id: String(passkey.id) },
      'mfa.passkeys.remove',
      codes[0]
    );
    expect(last.statusCode).toBe(204);
    expect(
      await queryDb(ctx.server, MFA_MODEL.recoveryCode, 'count', { where: { userId: owner.id } })
    ).toBe(0);
    const after = await http().post('/admin/login', {
      body: { email: owner.email, password: 'Password123' },
    });
    expect(after.body.data.token).toEqual(expect.any(String));

    expect((await rq({ url: `/admin/users/${owner.id}`, method: 'DELETE' })).statusCode).toBe(200);
  });

  test('a body with none of the three objects names all three', async () => {
    const res = await putSettings({});
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.body)).toContain('Provide mfa, trustedDevices or passkeys');
  });

  test.each([[{ enabled: 'yes' }], [{}], [{ enabled: true, extra: 1 }]])(
    'the passkeys object %j is rejected by the validator',
    async (passkeys) => {
      const res = await putSettings({ passkeys });
      expect(res.statusCode).toBe(400);
    }
  );

  test('disabling the second factor takes the passkeys with it', async () => {
    await seedPasskey(editor.id, 700);
    await waitForNextTotpStep();

    const res = await editorRq(
      '/mfa/disable',
      'POST',
      {},
      await editorStepUp('mfa.disable', totpFor(editorSecret))
    );

    expect(res.statusCode).toBe(204);
    expect(await passkeyRows(editor.id)).toHaveLength(0);
    const state = await readUserState(ctx.server, editor.id);
    expect(state?.passkeyRegistrationChallenge ?? null).toBeNull();
    expect(state?.passkeyRegistrationChallengeExpiresAt ?? null).toBeNull();
  });
});
