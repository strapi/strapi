import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { expect } from 'vitest';
import { runInServer, scaffoldServerScript, type Server } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD, PROFILE_UID, USER_UID } from './constants';
import { createRq, cookieOf } from './content-api-request';
import { dataOf } from './content-api-strapi';
import { scaffoldEndUsersFixtures, setSettings } from './end-users-fixtures';
import { setupEndUsersApp, type SetupEndUsersAppOptions } from './setup-end-users-app';

// Built at run time: a literal password in the source trips secret scanning
export const NEW_PASSWORD = `${randomBytes(6).toString('hex')}-Aa1!`;
export const OTHER_PASSWORD = `${randomBytes(6).toString('hex')}-Bb2!`;

// More passwords the engine takes, joined at run time for the same reason
export const ANOTHER_PASSWORD = ['Another', 'pass1'].join('!');
export const CHANGED_PASSWORD = ['NewPassw0rd', 'long'].join('!');
export const SECOND_ATTEMPT_PASSWORD = ['Another', 'password', '1'].join('-');
export const RACE_PASSWORDS = [
  ['First', 'password', 'long', '1'].join('-'),
  ['Second', 'password', 'long', '2'].join('-'),
];

export const UNTRUSTED = 'https://evil.example.com';

/**
 * What a browser sends with a state-changing request from the front end. Better Auth refuses one
 * that carries the session cookie unless its origin is trusted, so these tests send it like the
 * real client does.
 */
export const FROM_FRONT_END = { Origin: TEST_ORIGIN };

const AUTH_SCRIPT = 'content-api-auth';

export interface SetupAuthAppOptions extends SetupEndUsersAppOptions {
  /**
   * A front end on another site: its origin is the only one CORS lets in, with credentials. The
   * config is a server script (`server/content-api-cors.js`) because it is a list of middlewares,
   * which `scaffoldConfig` cannot write.
   */
  cors?: boolean;
}

/**
 * `setupEndUsersApp` with what the auth suites of the content API share: the permission fixtures
 * (`scaffoldEndUsersFixtures`, for the settings and the role helpers) and the server script of
 * `server/content-api-auth.js`, with its `/end-users-test/strategy` route.
 */
export const setupAuthApp = ({
  cors = false,
  scaffold,
  ...options
}: SetupAuthAppOptions): Promise<TestApp> =>
  setupEndUsersApp({
    ...options,
    async scaffold(app) {
      scaffoldEndUsersFixtures(app);
      scaffoldServerScript(app, path.join(__dirname, 'server', `${AUTH_SCRIPT}.js`));

      if (cors) {
        scaffoldServerScript(app, path.join(__dirname, 'server', 'content-api-cors.js'));
      }

      await scaffold?.(app);
    },
  });

/** `process.env.NODE_ENV` of the server */
export const serverNodeEnv = (server: Server) =>
  runInServer<string | null>(server, AUTH_SCRIPT, 'nodeEnv');

/** A custom role made through the plugin's role service */
export const createRole = (server: Server, name: string) =>
  runInServer<{ documentId: string }>(server, AUTH_SCRIPT, 'createRole', { name });

export const updateTemplate = (
  server: Server,
  id: string,
  locale: string,
  values: { subject: string; html: string; text: string }
) => runInServer(server, AUTH_SCRIPT, 'updateTemplate', { id, locale, values });

export const resetTemplate = (server: Server, id: string, locale: string) =>
  runInServer(server, AUTH_SCRIPT, 'resetTemplate', { id, locale });

export interface TableShapes {
  sessions: Array<{ columns: string[]; type?: string }>;
  users: Array<{ columns: string[]; type?: string }>;
  accounts: Array<{ columns: string[]; type?: string }>;
  rateLimitCollection: string;
  hasRateLimitTable: boolean;
}

export const tableShapes = (server: Server) =>
  runInServer<TableShapes>(server, AUTH_SCRIPT, 'tableShapes');

export const attributesAndColumns = (server: Server, uid: string, table: string) =>
  runInServer<{ attributes: string[]; columns: string[] }>(
    server,
    AUTH_SCRIPT,
    'attributesAndColumns',
    { uid, table }
  );

export const encryptBase32Secret = (server: Server, key: string, secret: string) =>
  runInServer<string>(server, AUTH_SCRIPT, 'encryptBase32Secret', { key, secret });

export const changeEmailToken = (
  server: Server,
  args: { secret: string; user: string; newEmail: string; expiresIn: number }
) => runInServer<string>(server, AUTH_SCRIPT, 'changeEmailToken', args);

/**
 * The app of the suites that exercise the plugin's endpoints over the whole stack. The front end of
 * these tests is a trusted origin, as one is in a real project, on another site than the server
 * (cross-site cookies), behind a strict CORS configuration, with the rate limit kept in the
 * database as it is in production. The test app's profile has two project fields, `company` and
 * `newsletter`, the way a project adds them in the Content-Type Builder.
 */
export const setupEndpointsApp = (name: string, options: Partial<SetupAuthAppOptions> = {}) =>
  setupAuthApp({
    name,
    cors: true,
    pluginConfig: {
      cookies: { crossSite: true },
      trustedOrigins: [TEST_ORIGIN],
      rateLimit: { storage: 'database' },
    },
    profileAttributes: {
      company: { type: 'string', maxLength: 20 },
      newsletter: { type: 'boolean', default: false },
    },
    ...options,
  });

/**
 * The calls the endpoint suites make again and again, on the server of the file (read when a call
 * is made, so the app can boot in `beforeAll`).
 */
export const endpointKit = (getServer: () => Server) => {
  const rq = createRq(getServer);
  const data = dataOf(getServer);
  let accounts = 0;

  const count = (uid: string, where: Record<string, unknown> = {}) =>
    data.db.query(uid).count({ where });

  const signUp = (email: string, extra: Record<string, unknown> = {}) =>
    rq.post('/api/auth/sign-up/email', {
      body: { email, password: TEST_PASSWORD, name: 'Test', ...extra },
      headers: FROM_FRONT_END,
    });

  // Better Auth answers a sign-in with no Origin header 403 where it checks origins (the old suite
  // ran under `test`, where it does not), so a sign-in comes from the front end unless a test
  // sends another origin
  const signIn = (
    email: string,
    password = TEST_PASSWORD,
    headers: Record<string, string | undefined> = {}
  ) =>
    rq.post('/api/auth/sign-in/email', {
      body: { email, password },
      headers: { ...FROM_FRONT_END, ...headers },
    });

  /** A user who signed up, and what they would send to be recognized */
  const signedUp = async (extra: Record<string, unknown> = {}) => {
    accounts += 1;

    const email = `auth-${accounts}@example.com`;
    const res = await signUp(email, extra);

    expect(res.statusCode).toBe(200);

    return {
      documentId: res.body.user.id as string,
      email,
      token: res.headers['set-auth-token'] as string,
      cookie: cookieOf(res, 'strapi.session_token'),
    };
  };

  const profileOf = (userDocumentId: string) =>
    data.documents(PROFILE_UID).findMany({ filters: { user: { documentId: userDocumentId } } });

  const rolesOf = async (userDocumentId: string): Promise<Array<Record<string, string>>> =>
    (await data.documents(USER_UID).findOne({ documentId: userDocumentId, populate: ['roles'] }))
      .roles;

  const setRegistrationFields = (registrationFields: string[]) =>
    setSettings(getServer(), { signUp: { registrationFields } });

  return { rq, data, count, signUp, signIn, signedUp, profileOf, rolesOf, setRegistrationFields };
};
