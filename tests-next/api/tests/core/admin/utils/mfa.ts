import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import {
  queryDb,
  runInServer,
  scaffoldConfig,
  scaffoldServerScript,
  seed,
  type App,
  type Server,
} from '@strapi/tests-shared';

import {
  adminLogin,
  request,
  setupApp,
  SUPER_ADMIN,
  type Method,
  type Response,
  type SetupAppOptions,
} from '../../../helpers';
import { base32Decode, generateTotp } from './totp';

/**
 * Helpers of the two-factor API suites (`admin-mfa-*.api-test.ts`). The suites were written for
 * the old harness, in which Strapi ran in the test process; these keep their request calls and
 * their reads of the feature's internal models as they were, over a server in another process.
 */

/** The server script of these suites (`server/admin-mfa.js`). */
const SCRIPT = 'admin-mfa';

/** `TRUST_COOKIE_NAME` and `REFRESH_COOKIE_NAME` of @strapi/admin. */
export const TRUST_COOKIE = 'strapi_admin_mfa_trust';
export const REFRESH_COOKIE = 'strapi_admin_refresh';

/** The credentials of `SUPER_ADMIN`, for a login or a re-authentication. */
export const superAdminLoginInfo = { email: SUPER_ADMIN.email, password: SUPER_ADMIN.password };

/** The two-factor internal models. Not in the generated `UID.ContentType` of this workspace. */
export const MFA_MODEL = {
  factor: 'admin::mfa-factor',
  userState: 'admin::mfa-user-state',
  roleRequirement: 'admin::mfa-role-requirement',
  challenge: 'admin::mfa-challenge',
  recoveryCode: 'admin::mfa-recovery-code',
  event: 'admin::mfa-event',
  trustedDevice: 'admin::mfa-trusted-device',
  stepUp: 'admin::mfa-step-up',
} as const satisfies Record<string, UID.ContentType>;

/* -------------------------------------------------------------------------------------------------
 * App
 * -----------------------------------------------------------------------------------------------*/

/**
 * Turn the `unstableAdminMfa` future flag on or off in the app's config, and add the suites'
 * server script. The flag is read when Strapi loads its config, before any plugin registers, so
 * the feature's routes, policy, middleware, actions and models follow it: what the old suites did
 * with `config.set` in a `register` hook.
 */
export const scaffoldMfa = (app: App, { enabled = true }: { enabled?: boolean } = {}) => {
  scaffoldConfig(app, 'features', { future: { unstableAdminMfa: enabled } });
  scaffoldServerScript(app, path.join(__dirname, '../server/admin-mfa.js'));
};

/** A role to seed: `code` is how seeded users name it. */
export const role = (code: string) => ({ name: code, code, description: 'test' });

/** A user to seed, with the given role codes. */
export const user = (email: string, password: string, roles: string[]) => ({
  email,
  password,
  firstname: 'Mfa',
  lastname: 'User',
  roles,
});

/**
 * `setupApp` with the flag on (or off with `mfa: false`) and the suites' server script. The seed
 * plan gets `SUPER_ADMIN` first, as the old suites' instance always had it.
 */
export const setupMfaApp = ({
  mfa = true,
  scaffold,
  seed: plan = {},
  ...options
}: SetupAppOptions & { mfa?: boolean }) =>
  setupApp({
    ...options,
    async scaffold(app) {
      scaffoldMfa(app, { enabled: mfa });
      await scaffold?.(app);
    },
    seed: { ...plan, adminUsers: [SUPER_ADMIN, ...(plan.adminUsers ?? [])] },
  });

/** Seed a user in the running server, as `createUtils(strapi).createUser()` did mid-file. */
export const createUser = async (
  server: Server,
  email: string,
  password: string,
  roles: string[]
) => (await seed(server, { adminUsers: [user(email, password, roles)] })).adminUsers[0];

/** Seed a role in the running server, as `createUtils(strapi).createRole()` did mid-file. */
export const createRole = async (server: Server, code: string) =>
  (await seed(server, { adminRoles: [role(code)] })).adminRoles[0];

/* -------------------------------------------------------------------------------------------------
 * Requests
 * -----------------------------------------------------------------------------------------------*/

/** A response as supertest gave it: `statusCode`, plain headers with `set-cookie` as an array. */
export interface LegacyResponse {
  statusCode: number;
  // The tests read the bodies they expect: typing every route is not worth it here.
  body: any;
  headers: Record<string, any>;
}

interface LegacyOptions {
  body?: unknown;
  headers?: Record<string, string>;
  qs?: Record<string, unknown>;
}

export type LegacyRequest = ((
  options: LegacyOptions & { url: string; method?: Method | string }
) => Promise<LegacyResponse>) &
  Record<
    'get' | 'post' | 'put' | 'patch' | 'delete',
    (path: string, options?: LegacyOptions) => Promise<LegacyResponse>
  >;

const toLegacyResponse = (res: Response): LegacyResponse => {
  const headers: Record<string, any> = {};
  res.headers.forEach((value, name) => {
    headers[name] = value;
  });
  const cookies = res.headers.getSetCookie();
  if (cookies.length > 0) {
    headers['set-cookie'] = cookies;
  } else {
    delete headers['set-cookie'];
  }
  // supertest read an empty body (204) as `{}`
  return { statusCode: res.status, body: res.body ?? {}, headers };
};

/**
 * The old `createRequest({ strapi })` (anonymous) or `createAuthRequest({ strapi })` (with a
 * token): callable as `rq({ url, method, body, headers, qs })` and as `rq.post(url, { body })`.
 * A body-less `POST`, `PUT` or `PATCH` sends `{}`, as supertest's JSON default did for the
 * controllers that read `ctx.request.body`. `fetch` refuses a body on `GET`: it is dropped.
 */
export const createRequest = (server: Server, { token }: { token?: string } = {}) => {
  const send = async ({
    url,
    method = 'GET',
    body,
    headers,
    qs,
  }: LegacyOptions & { url: string; method?: Method | string }) => {
    const verb = method.toUpperCase() as Method;
    const hasBody = verb === 'POST' || verb === 'PUT' || verb === 'PATCH' || verb === 'DELETE';
    const res = await request(server, url, {
      method: verb,
      token,
      body: hasBody ? (body ?? (verb === 'DELETE' ? undefined : {})) : undefined,
      headers,
      query: qs,
    });
    return toLegacyResponse(res);
  };
  const shorthand =
    (method: Method) =>
    (url: string, options: LegacyOptions = {}) =>
      send({ ...options, url, method });

  return Object.assign(send, {
    get: shorthand('GET'),
    post: shorthand('POST'),
    put: shorthand('PUT'),
    patch: shorthand('PATCH'),
    delete: shorthand('DELETE'),
  }) as LegacyRequest;
};

/**
 * A real `SUPER_ADMIN` login: requests on it, and its `Authorization` header for a step-up that
 * the same login then spends (a step-up token belongs to the login that obtained it).
 */
export const superAdminSession = async (server: Server) => {
  const token = await adminLogin(server, SUPER_ADMIN.email, SUPER_ADMIN.password);
  return {
    rq: createRequest(server, { token }),
    headers: { Authorization: `Bearer ${token}` } as Record<string, string>,
  };
};

/** Requests as `SUPER_ADMIN`, with the token of a real login (`createAuthRequest({ strapi })`). */
export const createSuperAdminRequest = async (server: Server) =>
  createRequest(server, {
    token: await adminLogin(server, SUPER_ADMIN.email, SUPER_ADMIN.password),
  });

/** The `Set-Cookie` header of the cookie `name`, if the response sets it. */
export const setCookieFor = (res: LegacyResponse, name: string): string | undefined =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));

/* -------------------------------------------------------------------------------------------------
 * Two-factor state
 * -----------------------------------------------------------------------------------------------*/

/**
 * An admin session for a user, without a password or a second factor: what the old
 * `createUtils(strapi).login()` minted, for an enrolled user's session without a challenge.
 */
export const sessionTokenFor = (server: Server, email: string) =>
  runInServer<string>(server, SCRIPT, 'mintAdminToken', { email });

/** `{ Authorization }` of `sessionTokenFor`. */
export const bearerFor = async (server: Server, email: string) => ({
  Authorization: `Bearer ${await sessionTokenFor(server, email)}`,
});

/**
 * The state the suites start from: mode optional, 7 days of grace, trusted devices on for 30
 * days, passkeys on, no role required, and the given users with no factor. Through the real store
 * and service. One app per file makes it the only state a file has seen, but the suites assert
 * these values exactly, and the defaults of a fresh install are not what they assert.
 */
export const resetSharedMfaState = (
  server: Server,
  { userIds = [] }: { userIds?: Data.ID[] } = {}
) => runInServer(server, SCRIPT, 'resetMfaState', { userIds });

/** Writes the stored security settings, past the controller's validation and re-authentication. */
export const setSecuritySettings = (server: Server, value: Record<string, unknown>) =>
  runInServer(server, SCRIPT, 'setSecuritySettings', { value });

/** Sets a config value in the running server. `undefined` unsets it. */
export const setServerConfig = (server: Server, configPath: string, value: unknown) =>
  runInServer(server, SCRIPT, 'setConfig', { path: configPath, value: value ?? null });

/** A server script action of these suites. */
export const runMfaAction = <T = unknown>(server: Server, action: string, args?: unknown) =>
  runInServer<T>(server, SCRIPT, action, args);

/** The user's `admin::mfa-user-state` row (enforcement stamps, pending passkey ceremony), if any. */
export const readUserState = (server: Server, userId: Data.ID) =>
  queryDb<any>(server, MFA_MODEL.userState, 'findOne', { where: { userId: Number(userId) } });

/** Writes fields of the user's `admin::mfa-user-state` row, creating it if needed. */
export const writeUserState = async (
  server: Server,
  userId: Data.ID,
  data: Record<string, unknown>
) => {
  if (await readUserState(server, userId)) {
    await queryDb(server, MFA_MODEL.userState, 'update', {
      where: { userId: Number(userId) },
      data,
    });
    return;
  }
  await queryDb(server, MFA_MODEL.userState, 'create', {
    data: { userId: Number(userId), ...data },
  });
};

/* -------------------------------------------------------------------------------------------------
 * TOTP
 * -----------------------------------------------------------------------------------------------*/

/** The current code of an enrolment secret, generated independently of the server. */
export const totpFor = (secret: string) =>
  generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 });

/** A TOTP step is single use, so a test that needs a fresh code waits for the next one. */
export const waitForNextTotpStep = () =>
  new Promise((resolve) => {
    setTimeout(resolve, (31 - (Math.floor(Date.now() / 1000) % 30)) * 1000);
  });

/* -------------------------------------------------------------------------------------------------
 * Step-up re-authentication
 * -----------------------------------------------------------------------------------------------*/

/** `REAUTH_HEADER` of @strapi/admin: the request header a step-up token travels in. */
export const REAUTH_HEADER = 'X-Strapi-Reauth';

/** A proof for `POST /admin/mfa/reauth`. A bare string is a code: six digits are a TOTP code,
 * anything else a recovery code. */
export type StepUpProof =
  | string
  | { method: 'totp' | 'recovery'; code: string }
  | { method: 'password'; password: string }
  | { method: 'recent-login' }
  | { method: 'passkey'; challengeToken: string; assertion: unknown };

const proofBody = (proof: StepUpProof) =>
  typeof proof === 'string'
    ? { method: /^\d{6}$/.test(proof.replace(/\s+/g, '')) ? 'totp' : 'recovery', code: proof }
    : proof;

/** `POST /admin/mfa/reauth` with the session in `headers`, as it answered. */
export const requestStepUp = (
  server: Server,
  headers: Record<string, string>,
  action: string,
  proof: StepUpProof,
  { subjectId }: { subjectId?: Data.ID } = {}
) =>
  createRequest(server).post('/admin/mfa/reauth', {
    headers,
    body: {
      action,
      ...(subjectId !== undefined ? { subjectId } : {}),
      ...proofBody(proof),
    },
  });

/**
 * `headers` plus a fresh step-up token for `action`, for the request that spends it. Throws with
 * the server's answer when the step-up is refused, so a test that expects it to pass fails on the
 * step-up rather than on the request after it.
 */
export const withStepUp = async (
  server: Server,
  headers: Record<string, string>,
  action: string,
  proof: StepUpProof,
  options: { subjectId?: Data.ID } = {}
): Promise<Record<string, string>> => {
  const res = await requestStepUp(server, headers, action, proof, options);
  if (res.statusCode !== 200) {
    throw new Error(
      `Step-up for ${action} was refused with ${res.statusCode}: ${JSON.stringify(res.body)}`
    );
  }
  return { ...headers, [REAUTH_HEADER]: res.body.data.reauthToken };
};
