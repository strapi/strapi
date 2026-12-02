import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Data } from '@strapi/types';
import {
  queryDb,
  runInServer,
  scaffoldDependency,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  request,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

let ctx: TestApp;
let rq: Client;

const REDIRECT_URL = 'http://localhost:3000/confirmed';

const uniqueCredentials = () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  return {
    username: `confirm_${suffix}`,
    email: `confirm_${suffix}@example.com`,
    password: 'Test1234',
  };
};

const enableEmailConfirmation = async () => {
  const adminRq = await createAdminClient(ctx.server, SUPER_ADMIN);
  const advanced = await adminRq.get('/users-permissions/advanced');
  expect(advanced.status).toBe(200);

  const res = await adminRq.put('/users-permissions/advanced', {
    body: {
      ...advanced.body.settings,
      allow_register: true,
      email_confirmation: true,
      email_confirmation_redirection: REDIRECT_URL,
    },
  });
  expect(res.status).toBe(200);
};

const failNextEmail = () =>
  runInServer(ctx.server, 'email-confirmation', 'failNextSend', {
    message: 'SMTP connection refused',
  });

const registerUser = async (credentials = uniqueCredentials()) => {
  const res = await rq.post('/local/register', { body: credentials });

  return { res, credentials };
};

interface StoredUser {
  id: Data.ID;
  documentId: Data.DocumentID;
  confirmationToken: string | null;
  confirmed: boolean;
}

const getUserByEmail = (email: string) =>
  queryDb<StoredUser>(ctx.server, 'plugin::users-permissions.user', 'findOne', {
    where: { email },
    select: ['id', 'documentId', 'confirmationToken', 'confirmed'],
  });

const confirmByToken = (token: string | null) =>
  request(ctx.server, `/api/auth/email-confirmation?confirmation=${token}`);

describe('Email confirmation API', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'up-email-confirmation',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldServerScript(app, path.join(__dirname, 'server/email-confirmation.js'));
      },
    });
    rq = createClient(ctx.server, { prefix: '/api/auth' });

    await enableEmailConfirmation();
  });

  afterAll(stopAllServers);

  describe('register', () => {
    test('persists confirmationToken and returns an unconfirmed user', async () => {
      const { res, credentials } = await registerUser();

      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({
        email: credentials.email,
        confirmed: false,
      });

      const userInDb = await getUserByEmail(credentials.email);

      expect(userInDb.confirmationToken).toEqual(expect.any(String));
      expect(userInDb.confirmed).toBe(false);
    });

    test('returns the same numeric id as stored in the database', async () => {
      const { res, credentials } = await registerUser();

      expect(res.status).toBe(200);

      const userInDb = await getUserByEmail(credentials.email);

      expect(res.body.user.id).toBe(userInDb.id);
      expect(typeof res.body.user.id).toBe('number');
    });

    test('still persists confirmationToken when email delivery fails', async () => {
      await failNextEmail();

      const { res, credentials } = await registerUser();

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('Error sending confirmation email');

      const userInDb = await getUserByEmail(credentials.email);

      expect(userInDb).toBeTruthy();
      expect(userInDb.confirmationToken).toEqual(expect.any(String));
    });
  });

  describe('GET /auth/email-confirmation', () => {
    test('confirms a user with a valid token and redirects to the configured URL', async () => {
      const { res, credentials } = await registerUser();
      expect(res.status).toBe(200);
      const userInDb = await getUserByEmail(credentials.email);

      const confirmRes = await confirmByToken(userInDb.confirmationToken);

      expect(confirmRes.status).toBe(302);
      expect(confirmRes.headers.get('location')).toBe(REDIRECT_URL);

      const confirmedUser = await getUserByEmail(credentials.email);

      expect(confirmedUser.confirmed).toBe(true);
      expect(confirmedUser.confirmationToken).toBeNull();
    });

    test('can still confirm when register failed to send the email', async () => {
      await failNextEmail();

      const { res, credentials } = await registerUser();
      expect(res.status).toBe(400);
      const userInDb = await getUserByEmail(credentials.email);

      const confirmRes = await confirmByToken(userInDb.confirmationToken);

      expect(confirmRes.status).toBe(302);

      const confirmedUser = await getUserByEmail(credentials.email);

      expect(confirmedUser.confirmed).toBe(true);
    });

    test('rejects an unknown token with ValidationError', async () => {
      const confirmRes = await confirmByToken('not-a-real-token');

      expect(confirmRes.status).toBe(400);
      expect(confirmRes.body.error).toMatchObject({
        name: 'ValidationError',
        message: 'Invalid token',
      });
    });

    test('rejects a stale token after resend generates a new one', async () => {
      const { res, credentials } = await registerUser();
      expect(res.status).toBe(200);
      const firstToken = (await getUserByEmail(credentials.email)).confirmationToken;

      const resendRes = await rq.post('/send-email-confirmation', {
        body: { email: credentials.email },
      });

      expect(resendRes.status).toBe(200);

      const currentToken = (await getUserByEmail(credentials.email)).confirmationToken;

      expect(currentToken).toBeTruthy();
      expect(currentToken).not.toBe(firstToken);

      const staleRes = await confirmByToken(firstToken);

      expect(staleRes.status).toBe(400);
      expect(staleRes.body.error.message).toBe('Invalid token');

      const validRes = await confirmByToken(currentToken);

      expect(validRes.status).toBe(302);
    });
  });

  describe('GraphQL emailConfirmation', () => {
    const graphql = (body: { query: string; variables?: Record<string, unknown> }) =>
      request(ctx.server, '/graphql', { method: 'POST', body });

    test('returns jwt and user for a valid token', async () => {
      const { res: registerRes, credentials } = await registerUser();
      expect(registerRes.status).toBe(200);
      const token = (await getUserByEmail(credentials.email)).confirmationToken;

      const res = await graphql({
        query: /* GraphQL */ `
          mutation ConfirmEmail($confirmation: String!) {
            emailConfirmation(confirmation: $confirmation) {
              jwt
              user {
                id
                email
              }
            }
          }
        `,
        variables: { confirmation: token },
      });

      expect(res.status).toBe(200);
      expect(res.body.data.emailConfirmation).toMatchObject({
        jwt: expect.any(String),
        user: {
          id: expect.any(String),
          email: credentials.email,
        },
      });
    });

    test('returns a GraphQL error for an invalid token', async () => {
      const res = await graphql({
        query: /* GraphQL */ `
          mutation ConfirmEmail($confirmation: String!) {
            emailConfirmation(confirmation: $confirmation) {
              jwt
              user {
                id
              }
            }
          }
        `,
        variables: { confirmation: 'not-a-real-token' },
      });

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ emailConfirmation: null });
      expect(res.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: 'Invalid token',
            path: ['emailConfirmation'],
          }),
        ])
      );
    });
  });
});
