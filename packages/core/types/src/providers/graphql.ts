/**
 * The contract of a GraphQL provider, as an application or a package writes it.
 *
 * The GraphQL plugin loads the configured provider module, calls its `init` with the compiled
 * executable schema, endpoint, landing page flag, validation rules, error formatter, and
 * `providerOptions`, and mounts the returned provider's `fetch` handler on the GraphQL endpoint.
 *
 * This contract intentionally avoids importing the `graphql` package so non-GraphQL Strapi
 * applications never fail type-checking with `TS2307: Cannot find module 'graphql'`. Providers
 * that depend on `graphql` can narrow `TSchema`, `TValidationRule`, and `TError` to concrete
 * `graphql` types via generics or bivariant method parameters.
 *
 * The members use method syntax, so their parameters are checked bivariantly: a provider can
 * declare its own, narrower schema, validation rule, error, options, or context types.
 */

/** A value or a promise of it: the GraphQL plugin awaits what `init` returns. */
type Awaitable<T> = T | Promise<T>;

/**
 * A formatted GraphQL error matching the GraphQL specification (`GraphQLFormattedError`),
 * defined structurally to avoid a dependency on the `graphql` package.
 */
export type FormattedError = {
  readonly message: string;
  readonly locations?: ReadonlyArray<{ readonly line: number; readonly column: number }>;
  readonly path?: ReadonlyArray<string | number>;
  readonly extensions?: Record<string, unknown>;
};

/**
 * Per-request execution context passed to a GraphQL provider's `fetch` handler.
 */
export type Context = {
  state: Record<string, unknown>;
  signal?: AbortSignal;
  /** Incoming Web Fetch `Request` (distinct from `http`, reserved for Strapi's `HttpContext`). */
  request?: Request;
  /** @deprecated Transitional only until `@strapi/core` adopts `HttpContext` and `users-permissions` migrates off Koa controllers. */
  koaContext?: unknown;
  [key: PropertyKey]: unknown;
};

/**
 * Error formatting hook supplied by the GraphQL plugin to format GraphQL errors across parse,
 * validation, and execution phases before returning them to the client.
 */
export type FormatError<TError = unknown> = (
  formattedError: FormattedError,
  error: TError
) => FormattedError;

/**
 * Options passed by the GraphQL plugin to a provider factory's `init` method.
 *
 * @template TOptions - The `providerOptions` of the GraphQL config, passed as is.
 * @template TSchema - The executable GraphQL schema (e.g. `GraphQLSchema` from `graphql`).
 * @template TValidationRule - Validation rule type (e.g. `ValidationRule` from `graphql`).
 * @template TError - Raw error type passed to `formatError`.
 */
export type InitOptions<
  TOptions = Record<string, unknown>,
  TSchema = unknown,
  TValidationRule = unknown,
  TError = unknown,
> = {
  schema: TSchema;
  endpoint: string;
  landingPage: boolean;
  validationRules: ReadonlyArray<TValidationRule>;
  formatError: FormatError<TError>;
  providerOptions: TOptions;
};

/**
 * The initialized GraphQL provider returned by a provider module's `init` method.
 */
export type Provider = {
  /** Handles an incoming Web Fetch `Request` and returns a Web Fetch `Response`. */
  fetch(request: Request, context: Context): Promise<Response>;
  /** Reports whether the provider's interactive playground / landing page is enabled. */
  isPlaygroundEnabled(): boolean;
  /**
   * Optional Content-Security-Policy directive additions required by the provider's playground
   * (e.g. Apollo Sandbox or GraphiQL CDN origins). Merged into the security middleware's CSP
   * directives when the playground is enabled.
   */
  getCspDirectives?(): Record<string, string[]>;
  /** Optional cleanup hook called when Strapi destroys the GraphQL plugin. */
  destroy?(): Promise<void>;
};

/**
 * A GraphQL provider module, such as `@strapi/provider-graphql-apollo`, as the GraphQL plugin
 * loads it. Members besides `init` are allowed, such as a `name`; the plugin reads only `init`.
 *
 * Check a provider package's module with `satisfies`, which needs `@strapi/types` only as a
 * type-only dependency:
 *
 * @example
 * import type { Providers } from '@strapi/types';
 *
 * export = {
 *   init(options: Providers.GraphQL.InitOptions<{ graphiql?: boolean }>) {
 *     return {
 *       async fetch(request, context) {
 *         return new Response(JSON.stringify({ data: null }), {
 *           headers: { 'content-type': 'application/json' },
 *         });
 *       },
 *       isPlaygroundEnabled: () => Boolean(options.landingPage),
 *     };
 *   },
 * } satisfies Providers.GraphQL.Factory<{ graphiql?: boolean }>;
 *
 * In an application, `factories.createGraphQLProvider` from `@strapi/strapi` does the same and
 * keeps the module's own type.
 *
 * @template TOptions - The `providerOptions` of the GraphQL config.
 * @template TSchema - The executable GraphQL schema type.
 * @template TValidationRule - The GraphQL validation rule type.
 * @template TError - The raw error type passed to `formatError`.
 * @template TProvider - The provider `init` returns, with any extra members outside the contract.
 */
export type Factory<
  TOptions = Record<string, unknown>,
  TSchema = unknown,
  TValidationRule = unknown,
  TError = unknown,
  TProvider extends Provider = Provider,
> = {
  init(options: InitOptions<TOptions, TSchema, TValidationRule, TError>): Awaitable<TProvider>;
  [member: string]: unknown;
};
