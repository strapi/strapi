/**
 * The Users & Permissions GraphQL `login` mutation over the whole stack, while the compatibility
 * mode is on, in the two configurations the schema cases do not use: rate limiting on, and the
 * refresh cookie. Each runs in an app of its own, beside `graphql.api-test.ts` on another worker.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createClient, type Client, type TestApp } from '../../../helpers';
import { TEST_PASSWORD as PASSWORD } from '../utils/constants';
import { compatConfig } from '../utils/compat';
import { LOGIN, scaffoldGraphql } from '../utils/compat-graphql';
import { seedUpUser as seedUpUserIn, type SeedUpUserOptions } from '../utils/end-users-fixtures';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const WRONG = 'not-the-password';

let ctx: TestApp;
let rq: Client;

const seedUpUser = (opts: SeedUpUserOptions) => seedUpUserIn(ctx.server, opts);

const signIn = (identifier: string, password: string = PASSWORD) =>
  rq.post('/graphql', { body: { query: LOGIN, variables: { identifier, password } } });

describe('end-users compat: GraphQL sign-in rate limit', () => {
  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-graphql-rate-limit',
      pluginConfig: { ...compatConfig(), rateLimit: { enabled: true, storage: 'database' } },
      // The login selection reads it
      profileAttributes: { company: { type: 'string' } },
      scaffold: scaffoldGraphql,
    });
    rq = createClient(ctx.server);
  });

  afterAll(stopAllServers);

  it('limits the sixth login attempt like REST', async () => {
    await seedUpUser({ email: 'gql-rate@example.com' });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await signIn('gql-rate@example.com', WRONG);
    }

    const sixth = await signIn('gql-rate@example.com', WRONG);

    expect(sixth.body.data).toBeNull();
    expect(sixth.body.errors[0].message).toMatch(/too many requests/i);
  });
});

describe('end-users compat: GraphQL login with the refresh cookie', () => {
  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-compat-graphql-refresh',
      pluginConfig: { ...compatConfig({ refresh: { enabled: true, httpOnly: true } }) },
      // The login selection reads it
      profileAttributes: { company: { type: 'string' } },
      scaffold: scaffoldGraphql,
    });
    rq = createClient(ctx.server);
  });

  afterAll(stopAllServers);

  it('sets the refresh cookie, as /local does, when the refresh token is kept out of the body', async () => {
    await seedUpUser({ email: 'gql-cookie@example.com' });

    const res = await signIn('gql-cookie@example.com');
    const cookies = res.headers.getSetCookie();

    expect(res.body.errors).toBeUndefined();
    expect(res.body.data.login.jwt).toEqual(expect.any(String));
    expect(cookies.find((cookie) => cookie.startsWith('strapi_up_refresh='))).toMatch(/httponly/i);
  });
});
