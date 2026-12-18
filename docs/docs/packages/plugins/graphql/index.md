---
title: '@strapi/plugin-graphql'
sidebar_label: 'graphql'
description: 'Server plugin that builds a GraphQL schema from content types and serves it through a pluggable, framework-agnostic GraphQL provider.'
package: '@strapi/plugin-graphql'
tags: [backend, providers]
status: draft
review_notes:
  - Updated for the v6 GraphQL provider system POC (framework-agnostic Fetch API boundary, no Apollo or Koa dependencies in the plugin).
---

## Purpose

`@strapi/plugin-graphql` adds a GraphQL endpoint to a Strapi application. At `bootstrap`, the plugin turns content types and components into a standard `graphql-js` `GraphQLSchema` ("shadow CRUD"). It then hands that schema to a configured GraphQL provider package over a framework-agnostic Web Fetch (`Request` / `Response`) contract.

The plugin has no dependency on Apollo Server or Koa packages. It depends on `@strapi/provider-graphql-yoga` by default so installing `@strapi/plugin-graphql` works out of the box (playground included), and also officially supports `@strapi/provider-graphql-apollo` as well as custom `{ init }` provider modules.

## Key concepts

### Provider contract

Providers implement `GraphQLProviderModule` exported from `@strapi/plugin-graphql/providers` ([`server/src/providers/types.ts`](https://github.com/strapi/strapi/blob/develop/packages/plugins/graphql/server/src/providers/types.ts)):

- `init(options)` receives `schema`, `endpoint`, `landingPage`, `validationRules`, `formatError`, and `providerOptions`. All official providers apply `formatError` consistently across parse, validation, and execution errors.
- It returns a `GraphQLProviderInstance` with:
  - `fetch(request: Request, context: StrapiGraphQLContext): Promise<Response>`
  - `isPlaygroundEnabled(): boolean`
  - `getCspDirectives?(): Record<string, string[]>`: optional CSP directive additions merged by `@strapi/core`'s `strapi::security` middleware when the provider's playground is enabled
  - `destroy?(): Promise<void>`

[`server/src/providers/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/plugins/graphql/server/src/providers/index.ts) loads a provider by full package name or path (defaulting to `@strapi/provider-graphql-yoga`, or e.g. `@strapi/provider-graphql-apollo`), or accepts a pre-loaded `{ init }` module object directly.

### Bootstrap and HTTP bridge

The plugin has no `register` function. [`bootstrap.ts`](https://github.com/strapi/strapi/blob/develop/packages/plugins/graphql/server/src/bootstrap.ts) calls `service('content-api').buildSchema()`. If the schema is empty, it logs a warning and stops. Otherwise it:

1. Wraps field resolvers with `abortFieldsOnClientDisconnect(schema)`.
2. Initializes the configured provider with `createGraphQLProvider` and stores it on `strapi.plugin('graphql').provider` (so `strapi::security` can read `provider.getCspDirectives?.()`).
3. Stores `provider.isPlaygroundEnabled()` in `utils.playground`.
4. Mounts one `ALL` route at `endpoint` with `config.auth: false`. The route runs Strapi authentication (skipping `GET` HTML playground requests when enabled) and delegates to [`http-bridge.ts`](https://github.com/strapi/strapi/blob/develop/packages/plugins/graphql/server/src/http-bridge.ts).
5. Hooks `provider.destroy?.()` into `strapi.plugin('graphql').destroy`.

`http-bridge.ts` converts Strapi's incoming HTTP route context into a Web `Request` (enforcing `maxBodySize`, defaulting to 1 MB and returning HTTP 413 when exceeded) and `AbortSignal`, calls `provider.fetch(request, context)`, and streams the Web `Response` back (preserving multi-value `Set-Cookie` headers). It imports no Koa packages, exposes `context.request` as the Web `Request`, and passes a transitional `@deprecated koaContext` on `StrapiGraphQLContext` while `users-permissions` GraphQL mutations and resolver middlewares still rely on Koa.

This bridge is transitional. Once `@strapi/core` adopts Strapi's framework-agnostic `HttpContext` and Fetch-native HTTP server and `users-permissions` GraphQL mutations move off Koa controllers and `koa2-ratelimit`, `http-bridge.ts` and `koaContext` can be removed. The `provider.fetch(request, context)` contract stays unchanged.

[`abort-disconnected-request.ts`](https://github.com/strapi/strapi/blob/develop/packages/plugins/graphql/server/src/abort-disconnected-request.ts) checks `contextValue.signal?.aborted` before running each field resolver and throws a `CLIENT_DISCONNECTED` `GraphQLError` when the client disconnects.

### Config

The default config in `server/src/config/default-config.ts` sets `provider` to `'@strapi/provider-graphql-yoga'`, along with `providerOptions` (`{}`), `shadowCRUD` (`true`), `endpoint` (`/graphql`), `subscriptions` (`false`), `maxLimit` (`-1`), and `v4CompatibilityMode` (from `STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE`). The code also reads `depthLimit`, `defaultLimit`, `landingPage`, `maxBodySize` (1 MB default; returns HTTP 413 when exceeded), `generateArtifacts`, and `artifacts`. `bootstrap` logs a warning when `depthLimit` or `maxLimit` is not a positive finite number.

### Schema build and resolver wrapping

The `content-api` service ([`services/content-api/`](https://github.com/strapi/strapi/tree/develop/packages/plugins/graphql/server/src/services/content-api)) builds a Nexus schema, merges extension SDL, adds extension resolvers, wraps resolvers, and prunes unused types.

`wrapResolvers` in `services/content-api/wrap-resolvers.ts` records root `Query` arguments on `context.rootQueryArgsByPath` (so relation resolvers work identically across every provider), verifies `context.state.auth`, runs resolver middlewares, and runs policies through `createPoliciesMiddleware`.

## Related

- [@strapi/provider-graphql-yoga](../../providers/graphql-yoga/index.md): default GraphQL Yoga v6 provider (native Fetch API, GraphiQL, Envelop).
- [@strapi/provider-graphql-apollo](../../providers/graphql-apollo/index.md): Apollo Server 5 provider (core `executeHTTPGraphQLRequest`, no Koa adapter; for Apollo plugins, Studio, tracing, or federation).

### Custom provider example (`graphql-http`)

Any Fetch-compatible GraphQL server can be passed as a `{ init }` module (for example wrapping `graphql-http/lib/use/fetch`):

```ts
import { factories } from '@strapi/strapi';
import { GraphQLError } from 'graphql';
import { createHandler } from 'graphql-http/lib/use/fetch';

export default factories.createGraphQLProvider({
  async init({ schema, validationRules, formatError }) {
    const handler = createHandler({
      schema,
      validationRules,
      formatError(err) {
        const gqlErr = err instanceof GraphQLError ? err : new GraphQLError(String(err));
        const formatted = formatError(gqlErr.toJSON(), err);
        return new GraphQLError(formatted.message, {
          nodes: gqlErr.nodes,
          source: gqlErr.source,
          positions: gqlErr.positions,
          path: formatted.path,
          extensions: formatted.extensions,
        });
      },
    });
    return {
      fetch: (request, context) => handler(request, context),
      isPlaygroundEnabled: () => false,
    };
  },
});
```

- [Extension points](../../../architecture/04-extension-points.md): `register` and `bootstrap` phases.
- [Authentication](../../../architecture/08-authentication.md): Content API auth strategy.
