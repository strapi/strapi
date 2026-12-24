/**
 * Tokens issued by Users & Permissions (`{ id }` signed with its secret), accepted by the
 * Content API strategy while the compatibility mode is on, until the cut-off, and only once a
 * completed migration is recorded. The app has compat on, the legacy secret and a cut-off in
 * the future; the migration record is written through the plugin store, as the migration will.
 */
import { createHmac, randomBytes } from 'node:crypto';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';
import { bearer, PROFILE_UID, TEST_ORIGIN } from '../utils/constants';
import {
  emptyTables,
  resetRoles,
  scaffoldEndUsersFixtures,
  seedUpUser,
} from '../utils/end-users-fixtures';
import { ENGINE_UIDS } from '../utils/permissions';
import { setupEndUsersApp } from '../utils/setup-end-users-app';
import { signLegacyJwt } from '../utils/users-permissions-project';

const ROUTE = '/api/end-users-test/legacy';
const FUTURE = '2099-12-31';
const DAY_MS = 24 * 60 * 60 * 1000;

// A secret built at run time: a literal one would trip secret scanning
const makeLegacySecret = () => randomBytes(32).toString('hex');
const LEGACY_SECRET = makeLegacySecret();

let ctx: TestApp;
let rq: Client;
let rqAdmin: Client;

/** Writes the migration record and drops the cached read */
const recordMigration = (record: Record<string, unknown> | null) =>
  runInServer(ctx.server, 'legacy-tokens', 'recordMigration', { record });

/** `undefined` leaves the date unset, which is 30 days after the recorded cutover */
const setCutoff = (until: string | undefined) =>
  runInServer<{ original: string }>(ctx.server, 'legacy-tokens', 'setCutoff', { until });

const completedAt = (cutover: Date) => ({ status: 'completed', cutoverAt: cutover.toISOString() });

const call = (token: string) => rq.get(ROUTE, { headers: bearer(token) });

describe('end-users compat: legacy tokens', () => {
  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-legacy-tokens',
      pluginConfig: {
        compat: { usersPermissions: true, legacyJwt: { secret: LEGACY_SECRET, until: FUTURE } },
        trustedOrigins: [TEST_ORIGIN],
      },
      scaffold(app) {
        scaffoldEndUsersFixtures(app);
        scaffoldServerScript(app, path.join(__dirname, 'server/legacy-tokens.js'));
      },
    });
    rq = createClient(ctx.server);
    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  beforeEach(async () => {
    await emptyTables(ctx.server, [PROFILE_UID, ...ENGINE_UIDS]);
    await resetRoles(ctx.server);
    await recordMigration(completedAt(new Date(Date.now() + DAY_MS)));
  });

  afterAll(stopAllServers);

  it('accepts a legacy { id } token issued before the cut-off', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-ok@example.com' });

    const res = await call(signLegacyJwt(LEGACY_SECRET, { id: user.id }));

    expect(res.status).toBe(200);
    expect(res.body.documentId).toBe(user.documentId);
  });

  it('answers 401 for a token signed with another secret', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-bad@example.com' });

    const res = await call(signLegacyJwt(makeLegacySecret(), { id: user.id }));

    expect(res.status).toBe(401);
  });

  it('answers 401 for an expired token', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-expired@example.com' });

    const res = await call(signLegacyJwt(LEGACY_SECRET, { id: user.id }, { expiresIn: -60 }));

    expect(res.status).toBe(401);
  });

  it('answers 401 once the cut-off has passed, and works again when it is restored', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-until@example.com' });
    const token = signLegacyJwt(LEGACY_SECRET, { id: user.id });
    const { original } = await setCutoff('2000-01-01');

    try {
      expect((await call(token)).status).toBe(401);
    } finally {
      await setCutoff(original);
    }

    expect((await call(token)).status).toBe(200);
  });

  describe('with no date set, the window is counted from the recorded cutover', () => {
    let original: string;

    /** A token issued a day before the cutover, good for another hour */
    const issuedBefore = (userId: number | string, cutover: Date) =>
      jwt.sign(
        {
          id: userId,
          iat: Math.floor((cutover.getTime() - DAY_MS) / 1000),
          exp: Math.floor((Date.now() + 60 * 60 * 1000) / 1000),
        },
        LEGACY_SECRET,
        { algorithm: 'HS256' }
      );

    beforeEach(async () => {
      ({ original } = await setCutoff(undefined));
    });

    afterEach(async () => {
      await setCutoff(original);
    });

    it('accepts a token on the 10th day after the cutover', async () => {
      const user = await seedUpUser(ctx.server, { email: 'legacy-window-in@example.com' });
      const cutover = new Date(Date.now() - 10 * DAY_MS);

      await recordMigration(completedAt(cutover));

      expect((await call(issuedBefore(user.id, cutover))).status).toBe(200);
    });

    it('refuses the same token on the 31st day, though the config was written long before', async () => {
      const user = await seedUpUser(ctx.server, { email: 'legacy-window-out@example.com' });
      const cutover = new Date(Date.now() - 31 * DAY_MS);

      await recordMigration(completedAt(cutover));

      expect((await call(issuedBefore(user.id, cutover))).status).toBe(401);
    });
  });

  it('answers 401 when no completed migration is recorded', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-none@example.com' });
    const token = signLegacyJwt(LEGACY_SECRET, { id: user.id });

    await recordMigration(null);
    expect((await call(token)).status).toBe(401);

    await recordMigration({ status: 'running', cutoverAt: new Date().toISOString() });
    expect((await call(token)).status).toBe(401);
  });

  it('answers 401 for a token issued after the cutover', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-late@example.com' });
    const token = signLegacyJwt(LEGACY_SECRET, { id: user.id });

    await recordMigration(completedAt(new Date(Date.now() - DAY_MS)));

    expect((await call(token)).status).toBe(401);
  });

  it('answers 401 for a token with no expiry of its own, however far off the cut-off is', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-noexp@example.com' });
    const token = jwt.sign({ id: user.id }, LEGACY_SECRET, { algorithm: 'HS256' });

    expect((await call(token)).status).toBe(401);
  });

  it('answers 401 for a token that has expired, before the cut-off that is still ahead', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-expiry@example.com' });
    const live = signLegacyJwt(LEGACY_SECRET, { id: user.id }, { expiresIn: '1h' });
    const gone = signLegacyJwt(LEGACY_SECRET, { id: user.id }, { expiresIn: -1 });

    expect((await call(live)).status).toBe(200);
    expect((await call(gone)).status).toBe(401);
  });

  it('refuses a token of a user who has turned two-factor on, with TWO_FACTOR_REQUIRED, whatever the cut-off', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-2fa@example.com' });
    const token = signLegacyJwt(LEGACY_SECRET, { id: user.id });

    expect((await call(token)).status).toBe(200);

    await runInServer(ctx.server, 'legacy-tokens', 'setTwoFactor', {
      documentId: user.documentId,
      enabled: true,
    });

    const res = await call(token);

    expect(res.status).toBe(403);
    expect(res.body.error.details).toMatchObject({ code: 'TWO_FACTOR_REQUIRED' });
  });

  it('answers 401 for an unsigned token', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-none-alg@example.com' });
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
      id: user.id,
      iat: Math.floor(Date.now() / 1000),
    })}.`;

    expect((await call(unsigned)).status).toBe(401);
    // The same claims signed with the secret are accepted, so it is the missing signature
    expect(
      (
        await call(
          jwt.sign({ id: user.id }, LEGACY_SECRET, { algorithm: 'HS256', expiresIn: '1h' })
        )
      ).status
    ).toBe(200);
  });

  it('answers 401 for a token signed with the right secret and another algorithm', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-alg@example.com' });

    for (const algorithm of ['HS384', 'HS512'] as const) {
      const res = await call(signLegacyJwt(LEGACY_SECRET, { id: user.id }, { algorithm }));

      expect({ algorithm, status: res.status }).toEqual({ algorithm, status: 401 });
    }
  });

  it('answers 401 for a token whose header names an asymmetric algorithm but is signed with the secret', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-confusion@example.com' });
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

    // The classic confusion: the server holds a key for RS256, the attacker signs with it as an
    // HMAC secret. Here the secret is the HMAC key, so only the algorithm in the header is wrong.
    for (const alg of ['RS256', 'ES256']) {
      const unsigned = `${encode({ alg, typ: 'JWT' })}.${encode({
        id: user.id,
        iat: Math.floor(Date.now() / 1000),
      })}`;
      const signature = createHmac('sha256', LEGACY_SECRET).update(unsigned).digest('base64url');

      const res = await call(`${unsigned}.${signature}`);

      expect({ alg, status: res.status }).toEqual({ alg, status: 401 });
    }
  });

  it('answers 401 for a token with no issue date, which the cutover cannot place', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-noiat@example.com' });
    const token = jwt.sign({ id: user.id }, LEGACY_SECRET, {
      algorithm: 'HS256',
      noTimestamp: true,
    });

    expect((await call(token)).status).toBe(401);
  });

  it('refuses an unconfirmed user holding a valid token while confirmation is required, and lets them in when it is not', async () => {
    const user = await seedUpUser(ctx.server, {
      email: 'legacy-unconfirmed@example.com',
      confirmed: false,
    });
    const token = signLegacyJwt(LEGACY_SECRET, { id: user.id });

    expect(
      (
        await rqAdmin.put('/end-users/settings', {
          body: { signUp: { requireEmailVerification: true } },
        })
      ).status
    ).toBe(200);

    try {
      const refused = await call(token);

      expect(refused.status).toBe(403);
      expect(refused.body.error.details.code).toBe('EMAIL_NOT_VERIFIED');
    } finally {
      expect(
        (
          await rqAdmin.put('/end-users/settings', {
            body: { signUp: { requireEmailVerification: false } },
          })
        ).status
      ).toBe(200);
    }

    expect((await call(token)).status).toBe(200);
  });

  it('refuses a banned user holding a valid token with 403 USER_BANNED', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-ban@example.com', blocked: true });

    const res = await call(signLegacyJwt(LEGACY_SECRET, { id: user.id }));

    expect(res.status).toBe(403);
    expect(res.body.error.details.code).toBe('USER_BANNED');
  });

  it('counts the hits on the Advanced summary', async () => {
    const user = await seedUpUser(ctx.server, { email: 'legacy-count@example.com' });
    const before = await rqAdmin.get('/end-users/settings');
    const { legacy } = before.body.meta.config.compat.legacyJwtHits;

    expect((await call(signLegacyJwt(LEGACY_SECRET, { id: user.id }))).status).toBe(200);

    const after = await rqAdmin.get('/end-users/settings');

    expect(after.body.meta.config.compat.legacyJwtHits.legacy).toBe(legacy + 1);
  });
});
