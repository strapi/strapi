import type { ParameterizedContext } from 'koa';

import type { RouteConfig, MiddlewareHandler } from '../core';
import type { IsStrict } from '../core/strictness';

/**
 * What `verify` resolves to: nothing when the route disables auth, otherwise what the strategy's
 * `verify` resolves to, if it has one (`packages/core/core/src/services/auth/index.ts:123-135`).
 * Strategies define it, so strict types resolve it to `unknown`; without them it stays `any`.
 */
type VerifyResult = IsStrict extends true ? unknown : any;

/**
 * What a strategy's `authenticate` returns. The service awaits it, so it may also be returned
 * synchronously. An `error` (an `Error` or a message) answers 401.
 *
 * @template TCredentials - the credentials the strategy authenticates with, handed back to its `verify`
 * @template TAbility - the ability the strategy authenticates with, handed back to its `verify`
 */
export interface AuthenticationResponse<TCredentials = unknown, TAbility = unknown> {
  authenticated?: boolean;
  credentials?: TCredentials;
  ability?: TAbility;
  error?: Error | string | null;
}

/**
 * What the auth service stores in `ctx.state.auth` once a strategy authenticates the request, and
 * hands to that strategy's `verify`.
 *
 * A successful `authenticate` may omit the ability and credentials: the service then stores
 * `ability: null` and `credentials: undefined`, so `verify` narrows them before use.
 */
export interface AuthenticationInfo<TCredentials = unknown, TAbility = unknown> {
  strategy: Strategy<TCredentials, TAbility>;
  credentials: TCredentials | undefined;
  ability: TAbility | null;
}

/**
 * The auth config a strategy's `verify` receives. The service returns before calling `verify` when
 * the route disables auth (`auth: false`), and passes `{}` when the route sets no auth config.
 * Routes set `scope` as a list, but core callers of `strapi.auth.verify` pass a single scope, so
 * normalise it (for example with `castArray`) before use.
 */
export type StrategyVerifyConfig = { scope?: string | string[]; strategies?: string[] };

/**
 * An auth strategy, registered with `strapi.auth.register(type, strategy)`.
 *
 * `verify` receives the ability and credentials returned by the same strategy's `authenticate`,
 * so registering a strategy infers them from it.
 */
export interface Strategy<TCredentials = unknown, TAbility = unknown> {
  name: string;
  authenticate: (
    ctx: ParameterizedContext
  ) =>
    | AuthenticationResponse<TCredentials, TAbility>
    | Promise<AuthenticationResponse<TCredentials, TAbility>>;
  /**
   * Throws to deny the request. The service awaits what it returns, so it may be synchronous.
   *
   * Declared as a method so that a typed strategy (`Strategy<Credentials, Ability>`) is assignable
   * to `Strategy`.
   */
  verify?(auth: AuthenticationInfo<TCredentials, TAbility>, config: StrategyVerifyConfig): unknown;
}

/**
 * The ability and credentials an `authenticate` response carries, across all of its branches.
 */
type ResponseAbility<TResponse> = TResponse extends { ability?: infer TAbility }
  ? Exclude<TAbility, undefined>
  : never;
type ResponseCredentials<TResponse> = TResponse extends { credentials?: infer TCredentials }
  ? Exclude<TCredentials, undefined>
  : never;

/**
 * The strategy `register` accepts. It infers the whole `authenticate` response, so a strategy whose
 * branches return different credentials (or abilities) gives `verify` their union.
 *
 * `verify` is typed from `authenticate` only when `authenticate` comes first in the object literal:
 * TypeScript types context-sensitive members in order.
 *
 * Unlike `Strategy.verify`, `verify` is a function property here, so `register` checks its parameter
 * strictly: a `verify` that claims `ability` is never `null` (or `credentials` never `undefined`) is
 * rejected.
 */
type RegisteredStrategy<TResponse> = {
  name: string;
  authenticate: (ctx: ParameterizedContext) => TResponse | Promise<TResponse>;
  verify?: (
    auth: AuthenticationInfo<ResponseCredentials<TResponse>, ResponseAbility<TResponse>>,
    config: StrategyVerifyConfig
  ) => unknown;
};

export interface AuthenticationService {
  register: <TResponse extends AuthenticationResponse = AuthenticationResponse>(
    type: string,
    strategy: RegisteredStrategy<TResponse>
  ) => AuthenticationService;
  authenticate: MiddlewareHandler;
  verify: (
    auth: AuthenticationInfo,
    config?: RouteConfig['auth'] | StrategyVerifyConfig
  ) => Promise<VerifyResult>;
}
