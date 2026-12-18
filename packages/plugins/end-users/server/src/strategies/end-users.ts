import { errors } from '@strapi/utils';
import type { Core } from '@strapi/types';
import type { Context } from 'koa';

import { PLUGIN_ID, USER_UID } from '../constants';
import type abilityService from '../services/ability';
import type roleService from '../services/role';
import type compatService from '../services/compat';
import type settingsService from '../services/settings';
import type { RoleSummary } from '../services/role';
import type { AuthEngine } from '../engine/types';
import { readCompatConfig } from '../compat/config';
import { resolveLegacyUserId, verifyLegacyBearer } from '../compat/legacy-jwt';
import { toUpRole } from '../compat/shapes';
import type { UpRole } from '../compat/shapes';
import { banState } from '../utils/ban';

export const STRATEGY_NAME = 'end-users';

/** The name the strategy answers to while the Users & Permissions compatibility mode is on. */
export const COMPAT_STRATEGY_NAME = 'users-permissions';

export const strategyName = (compat: boolean): 'end-users' | 'users-permissions' =>
  compat ? COMPAT_STRATEGY_NAME : STRATEGY_NAME;

/**
 * Whether a strategy name is this plugin's strategy: the name it has under the current mode. With
 * the compatibility mode off, a strategy called `users-permissions` is not this plugin's.
 */
export const isEndUsersStrategy = (name: unknown, compat: boolean): boolean =>
  name === strategyName(compat);

/**
 * Route scopes `verify` lets any caller of this strategy through, Public and signed-in alike, with
 * no grant: what they answer is the caller's own. `GET /api/end-users/permissions/me` is one: a front
 * end asks it what to show before it knows what the caller may do. A list here, not a route with
 * `auth: { scope: [] }`, because core fills an empty scope list with the route's own action.
 */
export const ALWAYS_ALLOWED_SCOPES: readonly string[] = Object.freeze([
  'plugin::end-users.permissions.forCaller',
]);

/** What `ctx.state.user` is for a signed-in end user, and what `credentials` holds. */
export interface EndUserCredentials {
  /** The database id. Prefer `documentId`. */
  id: number;
  documentId: string;
  email: string;
  username: string | null;
  name: string;
  image: string | null;
  emailVerified: boolean;
  roles: Array<{ documentId: string; name: string; type: string }>;
  /** The first role, as users-permissions shows its one role. Only while that mode is on. */
  role?: UpRole | null;
  /**
   * Whether the session this request was made with passed a second factor (see the engine's
   * `second-factor` plugin). Not enumerable, so it is neither listed with the user's attributes nor
   * serialized with them; a route policy that needs a second factor reads it by name.
   */
  readonly passedSecondFactor?: boolean;
}

type Plain = Record<string, unknown>;

interface Authentication {
  authenticated?: boolean;
  credentials?: unknown;
  ability?: unknown;
  error?: Error | null;
}

interface AuthenticationInfo {
  credentials: unknown;
  ability: unknown;
}

/** What `verify` asks of an ability: whether an action, a route's scope, is allowed. */
interface ScopeAbility {
  can(action: string): boolean;
}

/** Methods that do not change anything, so a request forged from another site gains nothing. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Every header of the request, as the engine reads them (the session cookie, a Bearer token). */
const toHeaders = (ctx: Context) => {
  const headers = new Headers();

  for (const [name, value] of Object.entries(ctx.request.headers)) {
    if (value === undefined) {
      continue;
    }

    for (const item of Array.isArray(value) ? value : [value]) {
      headers.append(name, item);
    }
  }

  return headers;
};

/**
 * The Content API authentication strategy of end users.
 *
 * It answers, for every request that reaches a route with Content API auth and was not taken by an
 * API token first:
 *
 * - a valid session (the session cookie, or a Bearer session token): the user, with their roles
 * - no credentials at all: the Public role
 * - credentials that are not good (unknown, expired, revoked): 401, never the Public role
 * - with the Users & Permissions compatibility mode on, until `legacyJwt.until`: a Bearer token
 *   Users & Permissions issued counts as a session of its user
 * - a banned user: 403 with `details.code` `USER_BANNED`
 * - an unverified user, while the Sign-in settings require a verified email: 403
 *   `EMAIL_NOT_VERIFIED`
 * - a user holding a role that requires two-factor authentication, without it enabled, or whose
 *   session did not pass a second factor (a provider, a link or an emailed code signed it in, or
 *   it is an old Users & Permissions token, which has no session): 403 `TWO_FACTOR_REQUIRED`
 * - a user who turned two-factor on, holding an old Users & Permissions token (which never passed
 *   one), whatever their roles: 403 `TWO_FACTOR_REQUIRED`. Their other sign-ins ask for the second
 *   factor when they are made (password, magic link, emailed or texted code); a provider and a
 *   passkey sign-in do not, because the provider or the passkey is the second factor
 * - a request made with the session cookie from an origin that is not trusted (a write, or a read
 *   that sends `Origin`): 403 `ORIGIN_NOT_TRUSTED`
 *
 * `verify` then asks the ability whether the route's scope is allowed.
 */
const createEndUsersStrategy = (strapi: Core.Strapi, compat = false) => {
  const plugin = () => strapi.plugin(PLUGIN_ID);
  const engine = () => plugin().service('engine').get() as AuthEngine;
  const roles = () => plugin().service('role') as ReturnType<typeof roleService>;
  const abilities = () => plugin().service('ability') as ReturnType<typeof abilityService>;
  const settings = () => plugin().service('settings') as ReturnType<typeof settingsService>;
  const compatHits = () => plugin().service('compat') as ReturnType<typeof compatService>;

  const invalidCredentials = () => new errors.UnauthorizedError('Invalid credentials');

  /**
   * Cookies the engine wants the client to have: the fresh cookie of an extended session, or the
   * cookies that clear a stale one. A response that sets a session cookie is never kept by a
   * shared cache, which would hand it to the next client.
   */
  const sendCookies = (ctx: Context, cookies: string[]) => {
    if (cookies.length === 0) {
      return;
    }

    ctx.append('Set-Cookie', cookies);
    ctx.set('Cache-Control', 'private, no-store');
  };

  /**
   * A browser sends the session cookie with any request to this server, a form posted from another
   * site included (with `SameSite=None`, which `cookies.crossSite` sets, and Strapi parses form and
   * multipart bodies). So a request that may change something, made with the cookie, has to come
   * from a trusted origin or the server's own: the rule the engine applies to its own endpoints,
   * with the engine's matcher. The `Origin` header, or the `Referer` when there is none; neither,
   * or `null`, is refused, as the engine refuses them. A Bearer request is not checked: no browser
   * adds the header by itself, so another site cannot forge one.
   *
   * The refusal is a `PolicyError`, not a bare `ForbiddenError`: on a GET, core's `authorize`
   * middleware (the public-files route runs first and wraps the route) turns any other
   * `ForbiddenError` into a bare `ctx.forbidden()`, and the message and the code are lost. Only a
   * `PolicyError` is shown publicly on a 403. It is still a 403.
   */
  const assertTrustedOrigin = async (ctx: Context) => {
    const method = ctx.method.toUpperCase();

    // A read changes nothing, but its answer must not reach a page of another origin: a browser
    // sends the cookie with a cross-origin fetch (`SameSite=None`), and CORS rules that let any
    // origin read with credentials would hand that page what the user may read. Such a fetch always
    // sends `Origin`; a link followed or a page loaded sends none, and is let through whatever its
    // Referer says. A preflight carries no cookie.
    if (SAFE_METHODS.has(method)) {
      const { origin } = ctx.request.headers;

      if (method === 'OPTIONS' || origin === undefined) {
        return;
      }

      if (origin === '' || origin === 'null' || !(await engine().isTrustedOrigin(origin))) {
        throw new errors.PolicyError('Origin not trusted', { code: 'ORIGIN_NOT_TRUSTED' });
      }

      return;
    }

    // The headers as sent (`ctx.get('referer')` would prefer a `Referrer` header, which no browser
    // sends and the engine does not read)
    const { origin: originHeader, referer } = ctx.request.headers;
    const origin = originHeader || referer || '';

    if (origin === '' || origin === 'null') {
      throw new errors.PolicyError('Missing or null Origin', { code: 'ORIGIN_NOT_TRUSTED' });
    }

    if (!(await engine().isTrustedOrigin(origin))) {
      throw new errors.PolicyError('Origin not trusted', { code: 'ORIGIN_NOT_TRUSTED' });
    }
  };

  /** The signed-in user: the row, and the roles they hold. */
  const toCredentials = (
    user: Plain,
    held: RoleSummary[],
    secondFactor: boolean
  ): EndUserCredentials => {
    const credentials: EndUserCredentials = {
      id: user.id as number,
      documentId: user.documentId as string,
      email: user.email as string,
      username: (user.username as string | null | undefined) ?? null,
      name: user.name as string,
      image: (user.image as string | null | undefined) ?? null,
      emailVerified: Boolean(user.emailVerified),
      roles: held.map(({ documentId, name, type }) => ({ documentId, name, type })),
    };

    // Next to `roles`, never instead of them: code written for users-permissions reads one `role`
    if (compat) {
      credentials.role = toUpRole(held);
    }

    Object.defineProperty(credentials, 'passedSecondFactor', {
      value: secondFactor,
      enumerable: false,
    });

    return credentials;
  };

  /**
   * A Bearer value that is not a session may be a token Users & Permissions issued, while the
   * cut-off (`legacyJwt.until`) is in the future. Answers the `documentId` of its user, or `null`:
   * no match, a user that is gone, or the bridge closed. A match is counted.
   */
  const legacyUserId = async (ctx: Context): Promise<string | null> => {
    const parts = (ctx.request.headers.authorization ?? '').split(/\s+/);

    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
      return null;
    }

    const hit = await verifyLegacyBearer(strapi, parts[1], readCompatConfig(strapi));

    if (!hit) {
      return null;
    }

    const userId = await resolveLegacyUserId(strapi, hit);

    if (userId) {
      compatHits().recordLegacyHit(hit.kind);
    }

    return userId;
  };

  /**
   * Whose request this is: the `documentId` of the session's user, or of a legacy token's, and
   * whether the session passed a second factor (a legacy token has no session, so it did not), or
   * the refusal (`Authentication`) of credentials that are not good, or `null` for no credentials at
   * all.
   */
  const identify = async (
    ctx: Context
  ): Promise<
    | { userId: string; cookies: string[]; secondFactor: boolean; legacy?: true }
    | { refusal: Authentication }
    | null
  > => {
    // An error here (the database is down) is an error, not a request with no credentials: it
    // propagates and answers 500, and the request is never given the Public role because of it.
    const { session, credentials, source, setCookies } = await engine().lookupSession(
      toHeaders(ctx)
    );

    if (session) {
      if (source === 'cookie') {
        await assertTrustedOrigin(ctx);
      }

      // The engine sends a fresh cookie when it extends a session. A cookie client only keeps a
      // sliding lifetime if that cookie reaches it. A Bearer client has no use for one.
      return {
        userId: session.userId,
        cookies: source === 'cookie' ? setCookies : [],
        secondFactor: session.passedSecondFactor === true,
      };
    }

    if (!credentials) {
      return null;
    }

    // A stale session cookie is cleared: kept, it would get the client a 401 on every request
    // until it ran out
    if (source === 'cookie') {
      sendCookies(ctx, setCookies);
    }

    // Only a Bearer value can be a legacy token, and only with the compatibility mode on
    const userId = compat && source === 'bearer' ? await legacyUserId(ctx) : null;

    // Credentials that are not good are a 401, never the Public role
    return userId
      ? { userId, cookies: [], secondFactor: false, legacy: true }
      : { refusal: { authenticated: false, error: invalidCredentials() } };
  };

  /**
   * The checks every request of a signed-in user passes, made on each one because a ban takes
   * effect on the next request. The errors are thrown, not returned: a returned error is always a
   * 401, and carries no code. They are `PolicyError`s so that their message and code survive core's
   * `authorize` on a GET (see `assertTrustedOrigin`).
   */
  const assertUsable = async (user: Plain, secondFactor: boolean): Promise<RoleSummary[]> => {
    if (banState(user) === 'active') {
      throw new errors.PolicyError('You have been banned from this application.', {
        code: 'USER_BANNED',
      });
    }

    // Read from the settings cache on every request, so a user who verifies their email is let in
    // by the next request and turning the setting on or off applies at once. The Content API
    // refuses the unverified; the auth endpoints, where they sign in and verify, never reach this
    // strategy.
    if (user.emailVerified !== true && (await settings().get()).signUp.requireEmailVerification) {
      throw new errors.PolicyError('Verify your email address to use this application.', {
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    const held = await roles().getForUser(user.documentId as string);

    // A role can require a second factor. Until the user has enabled one, the Content API refuses
    // them; the auth endpoints, where they enable it, never reach this strategy. Enabled is not
    // enough: a session made without one (a provider, a passkey that did not verify the user, an
    // old token) has to be refused until the user signs in again with it. A password, a link and
    // an emailed or texted code are asked for it at the sign-in itself.
    if (held.some((role) => role.requireTwoFactor)) {
      if (user.twoFactorEnabled !== true) {
        throw new errors.PolicyError('Two-factor authentication is required for your role.', {
          code: 'TWO_FACTOR_REQUIRED',
        });
      }

      if (!secondFactor) {
        throw new errors.PolicyError(
          'Sign in again with your second factor: this session did not use it, and your role requires it.',
          { code: 'TWO_FACTOR_REQUIRED' }
        );
      }
    }

    return held;
  };

  const authenticate = async (ctx: Context): Promise<Authentication> => {
    const identity = await identify(ctx);

    if (identity === null) {
      return {
        authenticated: true,
        credentials: null,
        ability: await abilities().forUser(null, []),
      };
    }

    if ('refusal' in identity) {
      return identity.refusal;
    }

    const user = (await strapi.db
      .query(USER_UID)
      .findOne({ where: { documentId: identity.userId } })) as Plain | null;

    // A session, or a legacy token, whose user is gone is not a credential
    if (!user) {
      return { authenticated: false, error: invalidCredentials() };
    }

    // An old token is a password-era credential: it never passed a second factor. A user who has
    // turned one on since signs in again, with it, instead of riding on the old token.
    if (identity.legacy && user.twoFactorEnabled === true) {
      throw new errors.PolicyError(
        'Sign in again with your second factor: this token did not use it, and your account has one.',
        { code: 'TWO_FACTOR_REQUIRED' }
      );
    }

    const held = await assertUsable(user, identity.secondFactor);

    const endUser = toCredentials(user, held, identity.secondFactor);
    // The row, not the credentials: conditions read `$user.<attribute>`, and the credentials carry
    // seven of them. The ability service leaves out what is private.
    const ability = await abilities().forUser(user, held);

    ctx.state.user = endUser;

    sendCookies(ctx, identity.cookies);

    return { authenticated: true, credentials: endUser, ability };
  };

  /**
   * The same rule as users-permissions: the route's scope has to be allowed, and a route without a
   * scope needs a signed-in user. One fix: Public is a role like any other, so when it allows
   * nothing the answer is 403, as it is for any role that may not. users-permissions answers 401,
   * which is the answer for credentials that are missing or bad, and here none of them is.
   *
   * A scope in `ALWAYS_ALLOWED_SCOPES` needs no grant: the ability is not asked about it.
   */
  const verify = (auth: AuthenticationInfo, config?: { scope?: string | string[] } | false) => {
    const { credentials: user, ability } = auth;
    const scope = config ? config.scope : undefined;

    if (!scope) {
      // Without a scope there is nothing to allow: any signed-in user, nobody else
      if (!user) {
        throw new errors.UnauthorizedError();
      }

      return;
    }

    const scopes = Array.isArray(scope) ? scope : [scope];
    const needed = scopes.filter((each) => !ALWAYS_ALLOWED_SCOPES.includes(each));

    if (scopes.length > 0 && needed.length === 0) {
      return;
    }

    if (!ability) {
      throw new errors.UnauthorizedError();
    }

    if (!needed.every((each) => (ability as ScopeAbility).can(each))) {
      throw new errors.ForbiddenError();
    }
  };

  return { name: strategyName(compat), authenticate, verify };
};

export default createEndUsersStrategy;
