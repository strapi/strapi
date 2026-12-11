import path from 'node:path';
import {
  queryDb,
  runInServer,
  scaffoldServerScript,
  type App,
  type Server,
} from '@strapi/tests-shared';

import type { Client } from '../../../helpers';
import { TEST_ORIGIN, TEST_PASSWORD } from './constants';
import { DEFAULT_AUTHENTICATED_PERMISSIONS, type PermissionRow } from './permissions';

export const FIXTURES_SCRIPT = 'end-users-fixtures';

/** Copy the server script of `setRolePermissions`, `seedUpUser` and `visibleFields` into the app. */
export const scaffoldEndUsersFixtures = (app: App) => {
  scaffoldServerScript(app, path.join(__dirname, 'server', `${FIXTURES_SCRIPT}.js`));
};

/**
 * Replaces every permission of the role with this `type` (`public`, `authenticated`, or `custom`
 * for the first custom role) by `rows`, through the plugin's permission service, so the ability
 * cache is cleared as it is in production.
 */
export const setRolePermissions = (
  server: Server,
  roleType: string,
  rows: ReadonlyArray<PermissionRow>
) => runInServer(server, FIXTURES_SCRIPT, 'setRolePermissions', { roleType, rows });

/** Both built-in roles as a new installation has them: Public holds nothing, Authenticated its defaults */
export const resetRoles = async (server: Server) => {
  await setRolePermissions(server, 'public', []);
  await setRolePermissions(server, 'authenticated', DEFAULT_AUTHENTICATED_PERMISSIONS);
};

/** Deletes every row of each type, one type after the other */
export const emptyTables = async (server: Server, uids: string[]) => {
  for (const uid of uids) {
    await queryDb(server, uid as never, 'deleteMany', { where: {} });
  }
};

/**
 * Signs a new user up through `/api/auth/sign-up/email` and gives the session token Better Auth
 * sends back (`set-auth-token`, the Bearer token) and the user's `documentId`. The user gets the
 * Authenticated role, as any new user does. `rq` has no path prefix.
 */
export const createSignedInUser = async (
  rq: Client,
  email: string
): Promise<{ token: string; documentId: string }> => {
  const res = await rq.post('/api/auth/sign-up/email', {
    body: { email, password: TEST_PASSWORD, name: email.split('@')[0] },
    headers: { Origin: TEST_ORIGIN },
  });

  const token = res.headers.get('set-auth-token');

  if (res.status !== 200 || !token) {
    throw new Error(
      `createSignedInUser: sign-up of ${email} answered ${res.status}: ${JSON.stringify(res.body)}`
    );
  }

  return { token, documentId: res.body.user.id as string };
};

export interface SeedUpUserOptions {
  email: string;
  username?: string;
  password?: string;
  /** `false` leaves the user without a credential account (an account that signs in elsewhere). */
  credential?: boolean;
  /** `bcrypt` stores a hash the way Users & Permissions did; the default is the engine's own. */
  hash?: 'engine' | 'bcrypt';
  confirmed?: boolean;
  blocked?: boolean;
  /** Stored with `blocked`, as an admin's ban gives one. */
  banReason?: string;
}

export interface SeededUpUser {
  /** The numeric id, which is what the compat payloads show next to `documentId`. */
  id: number;
  documentId: string;
  email: string;
  username: string | null;
  password: string;
}

/**
 * Creates an end user with a credential account, as a migrated project has them. The password is
 * built at run time (`TEST_PASSWORD`), never a literal in the source.
 */
export const seedUpUser = async (
  server: Server,
  opts: SeedUpUserOptions
): Promise<SeededUpUser> => {
  const password = opts.password ?? TEST_PASSWORD;
  const { id, documentId } = await runInServer<{ id: number; documentId: string }>(
    server,
    FIXTURES_SCRIPT,
    'seedUpUser',
    { ...opts, password }
  );

  return { id, documentId, email: opts.email, username: opts.username ?? null, password };
};

/** The attributes a permission can name on a content type: every one the admin lists in a role */
export const visibleFields = (server: Server, uid: string) =>
  runInServer<string[]>(server, FIXTURES_SCRIPT, 'visibleFields', { uid });

/** The settings service's `set`: merges the patch over the stored settings, as the admin's save does */
export const setSettings = (server: Server, patch: Record<string, unknown>) =>
  runInServer(server, FIXTURES_SCRIPT, 'setSettings', { patch });

/** Builds the engine again from the settings: a change to sign-up or the methods needs it */
export const reloadEngine = (server: Server) =>
  runInServer(server, FIXTURES_SCRIPT, 'reloadEngine');

/** The token of a new session of the user, without a sign-in, usable as a Bearer token */
export const createSession = (server: Server, userDocumentId: string) =>
  runInServer<{ token: string }>(server, FIXTURES_SCRIPT, 'createSession', { userDocumentId });
