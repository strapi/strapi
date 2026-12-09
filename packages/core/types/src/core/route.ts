import type { z } from 'zod/v4';
import type { LiteralUnion } from '../utils/string';
import type { MiddlewareHandler, MiddlewareReference } from './middleware';
import type { ControllerActionReference } from './controller';
import type { PolicyReference } from './policy';
import type { AuthenticationService } from '../modules/auth';
import type { IsStrict } from './strictness';

export type RouteInfo = {
  apiName?: string;
  pluginName?: string;
  type?: string;
};

/**
 * The namespaces of a route whose router does not name its own, e.g. a router typed `RouterInput`:
 * a relative policy name is accepted when it is relative to any API or plugin.
 */
type AnyRouteNamespace = `api::${string}` | `plugin::${string}`;

/**
 * A route config. With strict types, its policy and middleware references are checked against
 * their registries, as in {@link RouteConfigFor}: a middleware also takes the `{ name, config }` and
 * `{ resolve, config }` forms the runtime accepts, and a relative policy name is accepted in any
 * API or plugin namespace. Without strict types, develop's references: any policy name, and a
 * middleware name or inline handler.
 */
export type RouteConfig = {
  prefix?: string;
  middlewares?: IsStrict extends false ? Array<string | MiddlewareHandler> : MiddlewareReference[];
  policies?: IsStrict extends false
    ? Array<string | { name: string; config: unknown }>
    : PolicyReference<AnyRouteNamespace>[];
  auth?: false | { scope?: string[]; strategies?: string[] };
};

export type HandlerReference = string;

export type RouteInput = Omit<Route, 'info'> & { info?: Partial<RouteInfo> };

/**
 * A strategy a route passes as is in `auth.strategies`, instead of naming a registered one
 * (`packages/core/core/src/services/auth/index.ts:71-92`).
 */
type RouteAuthStrategy = Parameters<AuthenticationService['register']>[1];

/**
 * Route config whose policy and middleware references are checked against their registries.
 * See {@link PolicyReference} and {@link MiddlewareReference}. Unlike {@link RouteConfig},
 * `auth.strategies` accepts strategy objects, as the runtime does.
 */
type StrictRouteConfigFor<TNamespace extends string> = Omit<
  RouteConfig,
  'policies' | 'middlewares' | 'auth'
> & {
  policies?: PolicyReference<TNamespace>[];
  middlewares?: MiddlewareReference[];
  auth?: false | { scope?: string[]; strategies?: Array<string | RouteAuthStrategy> };
};

/**
 * Without strict types, a route config that develop's core router action config (the `config` of
 * `factories.createCoreRouter`) also accepts: `auth.scope` is required, a policy or middleware
 * `config` is an object, and a middleware has no `{ resolve, config }` form. Policy and middleware
 * names are not checked.
 */
type PermissiveRouteConfigFor<TNamespace extends string> = Pick<RouteConfig, 'prefix'> & {
  policies?: Array<PolicyName<TNamespace> | { name: PolicyName<TNamespace>; config: object }>;
  middlewares?: Array<
    MiddlewareHandler | MiddlewareName | { name: MiddlewareName; config: object }
  >;
  auth?: false | { scope: string[]; strategies?: Array<string | RouteAuthStrategy> };
};

/** A policy name, as `PolicyReference` suggests it without strict types. */
type PolicyName<TNamespace extends string> = Extract<PolicyReference<TNamespace>, string>;

/** A middleware name, as `MiddlewareReference` suggests it without strict types. */
type MiddlewareName = Extract<MiddlewareReference, string>;

/**
 * Route config whose policy and middleware references are checked against their registries, with
 * strict types. Without them, a config that `factories.createCoreRouter` also accepts.
 */
export type RouteConfigFor<TNamespace extends string = never> = IsStrict extends false
  ? PermissiveRouteConfigFor<TNamespace>
  : StrictRouteConfigFor<TNamespace>;

/**
 * A route whose string handlers must reference an action of `TControllers`, and whose policies and
 * middleware names must be registered once any policy or middleware is. See
 * {@link ControllerActionReference}, {@link PolicyReference} and {@link MiddlewareReference}.
 */
export type RouteInputFor<TControllers, TNamespace extends string = never> = Omit<
  RouteInput,
  'handler' | 'config'
> & {
  handler:
    ControllerActionReference<TControllers, TNamespace> | MiddlewareHandler | MiddlewareHandler[];
  config?: RouteConfigFor<TNamespace>;
};

export type HTTPMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ALL' | 'OPTIONS' | 'HEAD';

export interface Route {
  method: HTTPMethod;
  path: string;
  handler: HandlerReference | MiddlewareHandler | MiddlewareHandler[];
  info: RouteInfo;
  config?: RouteConfig;
  request?: RouteRequest;
  response?: RouteResponse;
  /**
   * HTTP status of a successful response, used to document the route (e.g. OpenAPI).
   * It does not change the status the handler sends.
   *
   * When omitted, `response` is documented under 200.
   * When set without `response`, the status is documented with no content (e.g. 204).
   */
  responseStatus?: number;
}

export interface SchemaReference {
  $ref: string;
}

export interface SchemaDefinition {
  type: 'object' | 'array' | 'string' | 'number' | 'boolean';
  properties?: Record<string, SchemaDefinitionOrReference>;
  items?: SchemaDefinitionOrReference; // for arrays
  required?: string[];
  description?: string;
}

export type SchemaDefinitionOrReference = SchemaDefinition | SchemaReference;

export interface RouteRequest {
  query?: Record<string, z.ZodType>;
  params?: Record<string, z.ZodType>;
  body?: HTTPMediaRecord;
}

export type RouteResponse = z.ZodType;

export type HTTPMediaRecord = Record<HTTPMediaType, z.ZodType>;

export type HTTPMediaType = LiteralUnion<
  | 'application/json'
  | 'application/xml'
  | 'application/x-www-form-urlencoded'
  | 'multipart/form-data'
  | 'text/plain; charset=utf-8'
  | 'text/html'
  | 'application/pdf'
  | 'image/png'
>;
