/**
 * The lockout holds with the rate limit kept in the database: Better Auth's rate limiter prunes
 * its own table, and the lockout's counters are in a table of their own. It waits past the longest
 * rate limit window, so it has a file of its own and runs beside the others.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD as PASSWORD } from '../utils/constants';
import { FROM_FRONT_END } from '../utils/content-api-auth';
import { createRq } from '../utils/content-api-request';
import { dataOf } from '../utils/content-api-strapi';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

let ctx: TestApp;

const rq = createRq(() => ctx.server);
const data = dataOf(() => ctx.server);

describe('end-users: the lockout holds with the rate limit kept in the database', () => {
  // Better Auth's database rate limiter deletes every row of its own table older than its longest
  // window, whenever a window rolls over. The lockout's counters are in a table of their own, so a
  // lockout of 15 minutes is still in force after that has run. The longest window is not the
  // configured one: Better Auth's own rules for the password-reset and verification-email routes
  // are 60 seconds whatever `rateLimit` says, and its pruning cutoff counts them, so no config value
  // of the test app shortens the wait. It is the 60 seconds, and two for the clock.
  const PAST_THE_LONGEST_WINDOW = 62_000;

  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'auth-lockout-database',
      pluginConfig: {
        // The sign-in rule of Better Auth (3 in 10 seconds) would answer 429 before the lock does
        rateLimit: {
          enabled: true,
          storage: 'database',
          customRules: { '/sign-in/*': { window: 10, max: 100 } },
        },
        trustedOrigins: [TEST_ORIGIN],
      },
    });
  });

  afterAll(stopAllServers);

  it('keeps a locked account locked after the rate limiter has pruned its table', async () => {
    const email = 'locked-in-database@example.com';
    const signedUp = await rq.post('/api/auth/sign-up/email', {
      body: { email, password: PASSWORD, name: 'Locked' },
      headers: FROM_FRONT_END,
    });

    expect(signedUp.statusCode).toBe(200);

    const signIn = (password: string) =>
      rq.post('/api/auth/sign-in/email', { body: { email, password }, headers: FROM_FRONT_END });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await signIn('not-the-password')).statusCode).toBe(401);
    }

    expect((await signIn(PASSWORD)).statusCode).toBe(403);

    // A request that opens a row of the rate limiter, then one that finds its window over: that
    // one deletes what is older than the longest window, in the rate-limit table
    await rq.get('/api/auth/get-session');
    await new Promise((resolve) => {
      setTimeout(resolve, PAST_THE_LONGEST_WINDOW);
    });
    await rq.get('/api/auth/get-session');

    expect(await data.db.query('plugin::end-users.lockout-counter').count()).toBe(1);
    expect((await signIn(PASSWORD)).body).toEqual({
      code: 'ACCOUNT_LOCKED',
      message: 'This account is locked. Try again later.',
    });
  }, 120_000);
});
