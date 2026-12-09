/**
 * Type-level regression tests, compiled by `yarn test:ts` (tsc -p tsconfig.json).
 * Custom auth strategies passed to `strapi.auth.register` (or `strapi.get('auth').register`).
 * The auth service hands a strategy's `verify` what the same strategy's `authenticate` returned,
 * and never calls `verify` when the route disables auth (`packages/core/core/src/services/auth`).
 * `@ts-expect-error` marks the shapes that must keep failing.
 */
import type { Context } from 'koa';

import type { Core, Modules } from '../..';

type Expect<T extends true> = T;
type Equal<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

declare const auth: Modules.Auth.AuthenticationService;

type Ability = { can: (scope: string) => boolean };
declare const ability: Ability;

type ApiToken = { id: number; type: 'read-only' | 'full-access' };
declare const apiToken: ApiToken;

type User = { id: number; email: string };
declare const user: User;

const toScopes = (scope: string | string[] | undefined) =>
  typeof scope === 'string' ? [scope] : (scope ?? []);

// The strategy types are part of the contract and can be named.
type Strategy = Modules.Auth.Strategy;
type AuthenticationInfo = Modules.Auth.AuthenticationInfo;
type AuthenticationResponse = Modules.Auth.AuthenticationResponse;

// Without type arguments they keep the untyped shapes (`unknown | null` is `unknown`).
export type DefaultAbility = Expect<Equal<AuthenticationInfo['ability'], unknown>>;
export type DefaultCredentials = Expect<Equal<AuthenticationInfo['credentials'], unknown>>;
export type DefaultResponseAbility = Expect<Equal<AuthenticationResponse['ability'], unknown>>;

// A strategy whose `verify` types the ability its own `authenticate` returns, and whose route
// config excludes `false` (mirrors a real app's public content strategy).
const publicContentStrategy = {
  name: 'public-content',
  async authenticate(ctx: Context) {
    if (ctx.request.header.authorization === undefined) {
      return { authenticated: false };
    }

    return { authenticated: true, credentials: null, ability };
  },
  verify(authInfo: { ability: Ability | null }, config: { scope?: string | string[] }) {
    const scopes = typeof config.scope === 'string' ? [config.scope] : config.scope;

    if (scopes === undefined || scopes.every((scope) => authInfo.ability?.can(scope)) === false) {
      throw new Error('Forbidden');
    }
  },
};

auth.register('content-api', publicContentStrategy);

// `verify` infers the ability and credentials from `authenticate`.
auth.register('content-api', {
  name: 'inferred',
  async authenticate() {
    return { authenticated: true, ability, credentials: apiToken };
  },
  verify(authInfo, config) {
    // The service stores `null` / `undefined` when a successful `authenticate` omits them.
    true satisfies Equal<typeof authInfo.ability, Ability | null>;
    true satisfies Equal<typeof authInfo.credentials, ApiToken | undefined>;
    true satisfies Equal<typeof authInfo.strategy, Modules.Auth.Strategy<ApiToken, Ability>>;
    // `verify` is never called for a route with `auth: false`.
    // Core callers of `strapi.auth.verify` pass a single scope.
    true satisfies Equal<typeof config, { scope?: string | string[]; strategies?: string[] }>;

    // @ts-expect-error `verify` must narrow the ability before use.
    authInfo.ability.can('api::article.article.find');

    if (authInfo.ability === null) {
      throw new Error('Forbidden');
    }

    if (toScopes(config.scope).every((scope) => authInfo.ability?.can(scope)) === false) {
      throw new Error('Forbidden');
    }
  },
});

// A `verify` whose config is annotated with the route auth config no longer compiles: core
// callers pass a single scope, which the route type does not allow.
const routeConfigStrategy = {
  name: 'route-config',
  authenticate: async () => ({ authenticated: true }),
  async verify(_authInfo: unknown, config: Core.RouteConfig['auth']) {
    if (config === false || config === undefined || config.scope === undefined) {
      throw new Error('Forbidden');
    }
  },
};
// @ts-expect-error `scope` may be a single string, which `Core.RouteConfig['auth']` rejects.
auth.register('content-api', routeConfigStrategy);

// Annotated with the verify config, it compiles.
auth.register('content-api', {
  name: 'verify-config',
  authenticate: async () => ({ authenticated: true }),
  async verify(_authInfo, config: Modules.Auth.StrategyVerifyConfig) {
    if (toScopes(config.scope).length === 0) {
      throw new Error('Forbidden');
    }
  },
});

// Core callers may pass a single scope or a list; routes declare a list.
declare const authenticated: AuthenticationInfo;
auth.verify(authenticated, { scope: 'api::article.article.find' });
auth.verify(authenticated, { scope: ['api::article.article.find'] });
export const scopeList: Core.RouteConfig['auth'] = { scope: ['api::article.article.find'] };
// @ts-expect-error the router validates route scopes as a list at boot.
export const singleScope: Core.RouteConfig['auth'] = { scope: 'api::article.article.find' };

// A strategy whose branches return different credentials gives `verify` their union.
auth.register('content-api', {
  name: 'user-or-token',
  async authenticate(ctx) {
    if (ctx.request.header.authorization === undefined) {
      return { authenticated: true, credentials: user };
    }

    return { authenticated: true, credentials: apiToken, ability };
  },
  async verify(authInfo) {
    true satisfies Equal<typeof authInfo.credentials, User | ApiToken | undefined>;
    true satisfies Equal<typeof authInfo.ability, Ability | null>;

    if (authInfo.credentials === undefined) {
      throw new Error('Unauthorized');
    }
  },
});

// TypeScript types context-sensitive members in order: with `verify` before `authenticate`,
// `verify` cannot see what `authenticate` returns.
auth.register('content-api', {
  name: 'verify-first',
  verify(authInfo) {
    true satisfies Equal<typeof authInfo.ability, unknown>;
  },
  authenticate(ctx: Context) {
    return { authenticated: ctx.request.header.authorization !== undefined, ability };
  },
});

// A typed strategy can be declared on its own.
export const typedStrategy: Modules.Auth.Strategy<ApiToken, Ability> = {
  name: 'typed',
  authenticate: async () => ({ authenticated: true, ability, credentials: apiToken }),
  async verify(authInfo) {
    if (authInfo.credentials?.type !== 'full-access') {
      throw new Error('Forbidden');
    }
  },
};

export const unnarrowedStrategy: Modules.Auth.Strategy<ApiToken, Ability> = {
  name: 'unnarrowed',
  authenticate: async () => ({ authenticated: true }),
  async verify(authInfo) {
    // @ts-expect-error `credentials` is possibly `undefined`, so `verify` must narrow it.
    if (authInfo.credentials.type !== 'full-access') {
      throw new Error('Forbidden');
    }
  },
};

// A `verify` cannot declare an ability that excludes the `null` the service stores.
const nonNullAbilityStrategy = {
  name: 'non-null-ability',
  async authenticate() {
    return { authenticated: true, ability };
  },
  verify(authInfo: { ability?: Ability }) {
    if (authInfo.ability?.can('api::article.article.find') !== true) {
      throw new Error('Forbidden');
    }
  },
};
// @ts-expect-error `verify` declares `ability?: Ability`, which excludes the `null` that
// `AuthenticationInfo.ability` can hold.
auth.register('content-api', nonNullAbilityStrategy);

// Nor can a full `AuthenticationInfo` shape narrowed to a non-null ability or defined credentials.
const fullShapeNonNullAbilityStrategy = {
  name: 'full-shape-non-null-ability',
  async authenticate() {
    return { authenticated: true, credentials: apiToken, ability };
  },
  verify(authInfo: Modules.Auth.AuthenticationInfo<ApiToken, Ability> & { ability: Ability }) {
    if (authInfo.ability.can('api::article.article.find') === false) {
      throw new Error('Forbidden');
    }
  },
};
// @ts-expect-error `verify` claims `ability` is never `null`, but the service stores `null` when a
// successful `authenticate` omits it.
auth.register('content-api', fullShapeNonNullAbilityStrategy);

const fullShapeDefinedCredentialsStrategy = {
  name: 'full-shape-defined-credentials',
  async authenticate() {
    return { authenticated: true, credentials: apiToken, ability };
  },
  verify(authInfo: Modules.Auth.AuthenticationInfo<ApiToken, Ability> & { credentials: ApiToken }) {
    if (authInfo.credentials.type !== 'full-access') {
      throw new Error('Forbidden');
    }
  },
};
// @ts-expect-error `verify` claims `credentials` is never `undefined`, but the service stores
// `undefined` when a successful `authenticate` omits them.
auth.register('content-api', fullShapeDefinedCredentialsStrategy);
auth.register('content-api', typedStrategy);

// `verify` is a method, so a typed strategy is assignable to the untyped `Strategy`.
export const strategies: Strategy[] = [typedStrategy];

const wrongAbilityStrategy = {
  name: 'wrong-ability',
  async authenticate() {
    return { authenticated: true, ability };
  },
  verify(authInfo: { ability: { cannot: (scope: string) => boolean } }) {
    return authInfo;
  },
};
// @ts-expect-error `verify` cannot expect another ability than `authenticate` returns.
auth.register('content-api', wrongAbilityStrategy);

auth.register('content-api', {
  name: 'false-config',
  authenticate: async () => ({ authenticated: true }),
  verify(_authInfo, config) {
    // @ts-expect-error the config is never `false`, so this branch is unreachable.
    return config === false;
  },
});

// Shapes of the strategies registered in this repository.

// Admin session strategy: `authenticate` only.
auth.register('admin', {
  name: 'admin',
  async authenticate(ctx: Context) {
    if (ctx.request.header.authorization === undefined) {
      return { authenticated: false };
    }

    return { authenticated: true, credentials: { id: 1 }, ability };
  },
});

// API token strategies: synchronous `verify` typed with `any` (content API and admin tokens).
auth.register('content-api', {
  name: 'content-api-token',
  async authenticate() {
    return { authenticated: true, ability, credentials: apiToken };
  },
  verify(authInfo: any, config: any) {
    if (authInfo.credentials.type !== 'full-access' && config.scope === undefined) {
      throw new Error('Forbidden');
    }
  },
});
auth.register('admin', {
  name: 'admin-token',
  async authenticate() {
    return { authenticated: false };
  },
  verify(authInfo: any): void {
    if (authInfo.credentials === undefined) {
      throw new Error('Unauthorized');
    }
  },
});

// Data transfer strategy: asynchronous `verify` with a default config.
auth.register('data-transfer', {
  name: 'data-transfer',
  authenticate: async () => ({ authenticated: true, ability, credentials: apiToken }),
  async verify(authInfo: any, config: any = {}) {
    if (authInfo.ability.can(config.scope) === false) {
      throw new Error('Forbidden');
    }
  },
});

// Users & permissions strategy: errors as messages, asynchronous untyped `verify`.
auth.register('content-api', {
  name: 'users-permissions',
  async authenticate(ctx: Context) {
    if (ctx.request.header.authorization === undefined) {
      return { error: 'Invalid credentials' };
    }

    return { authenticated: true, credentials: { id: 1 }, ability };
  },
  async verify(authInfo, config) {
    return { authInfo, config };
  },
});

// API test bypass strategy: synchronous `authenticate`, empty `verify`.
auth.register('content-api', {
  name: 'test-auth',
  authenticate() {
    return { authenticated: true };
  },
  verify() {},
});

// Untyped strategies, with an `Error`, keep compiling.
export const untypedStrategy: Strategy = {
  name: 'untyped',
  authenticate: async () => ({ authenticated: false, error: new Error('Unauthorized') }),
  verify: async (authInfo: AuthenticationInfo) => authInfo.ability,
};
auth.register('content-api', untypedStrategy);

// With strict types, what `verify` resolves to depends on the strategy: it is `unknown`.
async function checkVerify() {
  const result = await auth.verify(authenticated, { scope: ['api::article.article.find'] });
  // @ts-expect-error The result must be narrowed before use.
  result.credentials satisfies unknown;
  true satisfies Equal<typeof result, unknown>;
  await auth.verify(authenticated, false);
}
checkVerify satisfies unknown;
