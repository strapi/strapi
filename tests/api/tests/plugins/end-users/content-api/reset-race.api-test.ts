/**
 * A password reset token redeemed by several requests at once: one wins, the rest are told the
 * token is invalid. Repeated, since the databases differ in how a lost race surfaces (a unique
 * violation, a deadlock, a lock wait), and an answer other than 400 is a server error.
 *
 * SQLite serializes queries, not requests, so a pass here says little about Postgres or MySQL:
 * the CI jobs of those databases are where this proves anything.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documents, queryDb, stopAllServers } from '@strapi/tests-shared';

import { createClient, type Client, type TestApp } from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD } from '../utils/constants';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const VERIFICATION_UID = 'plugin::end-users.verification';
const ROUNDS = 5;
const CONTENDERS = 4;

describe('end-users: redeeming a password reset token at the same time', () => {
  let ctx: TestApp;
  let rq: Client;

  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-reset-race',
      pluginConfig: { trustedOrigins: [TEST_ORIGIN] },
    });
    rq = createClient(ctx.server);
  });

  afterAll(stopAllServers);

  // From the front end: these servers check the origin of a request
  const redeem = (token: string, newPassword: string) =>
    rq.post('/api/auth/reset-password', {
      headers: { Origin: TEST_ORIGIN },
      body: { token, newPassword },
    });

  it('answers 200 to one request and 400 to every other', async () => {
    const signedUp = await rq.post('/api/auth/sign-up/email', {
      body: { email: 'reset-race@example.com', password: TEST_PASSWORD, name: 'Race' },
      headers: { Origin: TEST_ORIGIN },
    });

    expect(signedUp.status).toBe(200);

    const documentId = signedUp.body.user.id as string;

    for (let round = 0; round < ROUNDS; round += 1) {
      const token = `token-race-${round}`;

      await documents(ctx.server, VERIFICATION_UID as never, 'create', {
        data: {
          identifier: `reset-password:${token}`,
          value: documentId,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        },
      });

      const results = await Promise.all(
        Array.from({ length: CONTENDERS }, (_, index) =>
          redeem(token, `Race-password-long-${round}-${index}`)
        )
      );

      expect(results.map(({ status }) => status).sort()).toEqual([
        200,
        ...Array(CONTENDERS - 1).fill(400),
      ]);

      // The token is spent, and the password of the one request that won is the only one that works

      expect(
        await queryDb(ctx.server, VERIFICATION_UID as never, 'count', {
          where: { identifier: `reset-password:${token}` },
        })
      ).toBe(0);

      const winner = results.findIndex(({ status }) => status === 200);
      const works: boolean[] = [];

      for (let index = 0; index < CONTENDERS; index += 1) {
        const signedIn = await rq.post('/api/auth/sign-in/email', {
          headers: { Origin: TEST_ORIGIN },
          body: {
            email: 'reset-race@example.com',
            password: `Race-password-long-${round}-${index}`,
          },
        });

        works.push(signedIn.status === 200);
      }

      expect(works.filter(Boolean)).toHaveLength(1);
      expect(works[winner]).toBe(true);
    }
  });
});
