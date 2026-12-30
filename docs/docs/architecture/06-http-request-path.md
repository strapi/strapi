---
title: HTTP request path
description: How Strapi handles an HTTP request from Koa to the response, for the Content API and the admin API.
status: draft
review_notes:
  - Drafted from internal research notes on Strapi v5 internals and verified against the code on develop; needs a maintainer review.
  - The statement that `strapi::session` adds `koa-session` before every listed middleware comes from reading `registerApplicationMiddlewares` and the session factory. No test confirms it.
  - The page does not cover the GraphQL plugin request path or the upload plugin `/uploads` route.
  - The `factories.createRoute` paragraphs in "Validation and sanitization" are new. They need a maintainer review.
  - Step 7 of "The route chain", the parse of a route created with `factories.createRoute`, is new. It needs a maintainer review.
  - The asynchronous parse of the extra keys in the content API helpers, which also applies to routes not created with `factories.createRoute`, is new. It needs a maintainer review.
---

This page follows one HTTP request through the server, from the Koa app to the response body. It covers the Content API (`/api/...`) and the admin API. What happens inside the Document Service is in [Document write path](./05-document-write-path.md). Tokens and sessions are in [Sessions and JWT](./08-authentication.md).

## Overview

```mermaid
sequenceDiagram
  participant Client
  participant G as Global middlewares
  participant Chain as Route chain
  participant Auth as Auth strategies
  participant Ctrl as Controller
  participant Svc as Service
  participant DS as Document Service

  Client->>G: GET /api/articles
  Note over G: logger, errors, security, cors, body and the others
  G->>Chain: router matches method and path
  Chain->>Chain: set ctx.state.route
  Chain->>Auth: authenticate(ctx) with the strategies of the route type
  Auth-->>Chain: ctx.state.auth holds strategy, credentials, ability
  Chain->>Auth: verify(auth, config.auth)
  Chain->>Chain: policies, then route middlewares
  Chain->>Ctrl: bound action find(ctx)
  Ctrl->>Ctrl: validateQuery, sanitizeQuery
  Ctrl->>Svc: find(sanitizedQuery)
  Svc->>DS: findMany and count
  DS-->>Svc: documents
  Svc-->>Ctrl: results and pagination
  Ctrl->>Ctrl: sanitizeOutput, transformResponse
  Ctrl-->>Chain: returns data and meta
  Chain->>Chain: return-body middleware sets ctx.body
  Chain-->>G: resolves
  G-->>Client: JSON body, or data null and error
```

## The Koa app and global middlewares

`createServer` in [`services/server/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/server/index.ts) creates the Koa app with the `server.proxy.*` settings and `server.app.keys`. It adds response helpers such as `ctx.send` and `ctx.notFound` (see [Response and errors](#response-and-errors)). The first middleware stores `ctx` in an `AsyncLocalStorage` (`services/request-context.ts`). Code that has no `ctx` argument can read the current request. For example, the core controller reads the `strapi-response-format` header this way.

In the bootstrap phase, `server.initMiddlewares()` reads the `middlewares` config (`config/middlewares.ts` in the app). Each entry is a name (`'strapi::cors'`), an object `{ name, config }`, or an object `{ resolve, config }` that loads a package or a path. Names come from the `middlewares` registry: `strapi::` for internal middlewares, `global::` for `src/middlewares`, and `plugin::` or `api::` for module middlewares. Each factory is called once as `factory(config, { strapi })`, and the result is added with `app.use()` in list order. An entry can also be a Koa middleware function, which is added with `app.use()` as is (it is not called as a factory). The new-project template uses this order:

| Middleware          | What it does                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `strapi::logger`    | Logs method, URL, duration and status after the rest of the chain completes.                                                                           |
| `strapi::errors`    | Catches the errors of every later middleware and writes the error body. Returns 404 when nothing set a status.                                         |
| `strapi::security`  | Sets security headers (CSP, HSTS, frame options) with `koa-helmet`.                                                                                    |
| `strapi::cors`      | Handles CORS with `@koa/cors`. The default origin is `*`.                                                                                              |
| `strapi::poweredBy` | Sets the `X-Powered-By` header.                                                                                                                        |
| `strapi::query`     | Replaces the Koa query getter with a `qs` parser, so `filters[title][$eq]=x` becomes a nested object.                                                  |
| `strapi::body`      | Parses JSON, form and multipart bodies with `koa-body`. Skips the GraphQL endpoint. Deletes uploaded temp files after the rest of the chain completes. |
| `strapi::session`   | Adds `koa-session`. Throws at boot if `app.keys` is empty.                                                                                             |
| `strapi::favicon`   | Serves the favicon.                                                                                                                                    |
| `strapi::public`    | Registers two routes: `GET /` redirects to the admin URL, and a `GET` route serves the `public` folder (except `/uploads`).                            |

`strapi::body` answers a multipart request whose files add up to more than `formidable.maxFileSize` (formidable's default is 200 MiB) with a 413 `PayloadTooLargeError`. formidable 2.x counts the file bytes of the whole request, not of each file. Its message is `FileTooBig` and its details are `{ code: 'FileTooBig', limit }`, with the limit in bytes. This happens before any route runs, so it also caps uploads that the upload plugin `sizeLimit` would accept.

Without a `middlewares` config, Strapi uses the same list with `strapi::session` before `strapi::query`. The boot fails if `strapi::errors`, `strapi::security`, `strapi::cors`, `strapi::query`, `strapi::body`, `strapi::public` or `strapi::favicon` is missing. `strapi::compression`, `strapi::ip`, `strapi::responseTime` and `strapi::responses` exist but are not in the default list.

:::note
`strapi::query`, `strapi::session` and `strapi::public` return no handler, so the list gets a pass-through handler at their position. `strapi::query` patches `app.request`. `strapi::public` registers routes. `strapi::session` calls `strapi.server.use()` while the list is resolved, which is before the listed handlers are added. Its position in the list does not change where `koa-session` runs.
:::

The Koa order is the order of the `app.use()` calls: the request context, then any `strapi.server.use()` call from a `register` function, then the configured list, then any `strapi.server.use()` call from a `bootstrap` function. `listen()` mounts the router after all of these. A middleware added in a `register` function runs before `strapi::errors`, so `strapi::errors` does not catch its errors.

## Routers and route registration

The server has one root router and two API routers. `listen()` calls `mount()`, which attaches both API routers to the root router and adds the root router to the Koa app.

- The content API router has the prefix `api.rest.prefix` (default `/api`).
- The admin API router has no prefix. Each admin router sets its own prefix.
- The root router holds `/_health` (always 204) and routes passed as an array to `strapi.server.routes()`, such as the `strapi::public` routes and the routes of an API router declared as an array.

In the bootstrap phase, `server.initRouting()` calls [`register-routes.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/server/register-routes.ts). It registers admin routes, then API routes, then plugin routes, then the OpenAPI route. A router can be an object or a factory. Strapi calls a factory with `{ strapi }` and writes the result back on the module. Then `strapi.server.routes(router)` sends a router object to the API router that matches `router.type`, and an array of routes to the root router.

| Source                                          | `type`                                               | Router prefix               | Example                                        |
| ----------------------------------------------- | ---------------------------------------------------- | --------------------------- | ---------------------------------------------- |
| Admin package (`strapi.admin.routes`)           | `admin` if not set                                   | `/admin` if not set         | `POST /admin/login`                            |
| App API router object (`src/api/<name>/routes`) | always `content-api`, even if it sets another `type` | the router `prefix`, if any | `GET /api/articles`                            |
| App API router declared as an array             | `api`: the routes go on the root router              | none                        | `GET /<route path>`                            |
| Plugin router with `type: 'content-api'`        | `content-api`                                        | `/<pluginName>` if not set  | `GET /api/upload/files`                        |
| Plugin router without `type`                    | `admin`                                              | `/<pluginName>` if not set  | `GET /content-manager/collection-types/:model` |

Plugin routes given as a plain array get the type `admin` and the prefix `/<pluginName>`. A route that has a `config.prefix` key skips the router prefix and goes on the API router directly. The users-permissions plugin sets `prefix: ''` on its auth routes, so the login route is `POST /api/auth/local`, not `/api/users-permissions/auth/local`.

For each route, except the routes of an API router declared as an array, the registration step also:

- sets `route.info` to `{ apiName }` or `{ pluginName }` (`pluginName: 'admin'` for the admin package);
- generates `config.auth.scope` when the handler is a string (see [Route config](#route-config));
- for `content-api` routers of APIs and plugins, merges the extra params from `strapi.contentAPI.addQueryParams()` and `addInputParams()` into `route.request`. Admin routers, including a plugin router declared as a plain array, never get them. A param added after `initRouting()` reaches no route. In development, Strapi logs one warning per late param when it is added ([`content-api/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/content-api/index.ts)).

So the routers of a module change shape at this step: before it, a router is an object or a factory; after it, every router is an object. A plugin router declared as a plain array stays an array, and so does an API router file that exports an array of routes. Strapi passes such an API array to `strapi.server.routes()` as is, so its routes go on the root router: no `/api` prefix, no `apiName` and no generated scope. To read the routes of a module router in any phase, use `routesOf` and `isBuiltRouter` from [`@strapi/utils`](https://github.com/strapi/strapi/blob/develop/packages/core/utils/src/module-routers.ts). `routesOf` returns an array of routes as is and never calls a factory: it returns the routes a factory exposes as `.routes` (the factories of `createContentApiRoutesFactory` do), or none. For a router object without routes, such as a router file that exports `{}`, it returns none.

A route added to a module router after `initRouting()` is never served. It has no `route.info` unless it was copied from a registered route, which keeps its `info`. `strapi.contentAPI.getRoutesMap()`, which backs `GET /admin/content-api/routes`, lists only routes whose `info.type` is `content-api`: it skips a new route added late, but still lists a copied one, although Strapi does not serve it. In development, Strapi logs one warning per late route without `info`, at the end of the bootstrap phase and when `getRoutesMap()` runs ([`late-routes.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/server/late-routes.ts)). A copied route keeps its `info`, so it gets no warning. It throws `contentAPI.getRoutesMap() called before routes are registered` when `initRouting()` has not completed, because the map would be incomplete. `initRouting()` sets the flag it checks ([`routes-registration.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/server/routes-registration.ts)). `strapi.isLoaded` cannot tell, since it stays `false` during the whole bootstrap phase.

The route manager in [`routing.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/server/routing.ts) validates each route with a Yup schema and adds `info.type` from the API router (`api` on the root router). An invalid route stops the boot with `Invalid route config`. An unknown handler, policy or middleware stops it with `Error creating endpoint <METHOD> <path>`.

## Route config

| Key                   | Meaning                                                                                                                     |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `method`, `path`      | HTTP method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `ALL`) and Koa router path.                                           |
| `handler`             | A string `'<controller>.<action>'`, a full UID such as `'api::article.article.find'`, a function, or an array of functions. |
| `config.auth`         | `false` for a public route, or `{ scope?, strategies? }`.                                                                   |
| `config.policies`     | Policy names or `{ name, config }` objects.                                                                                 |
| `config.middlewares`  | Middleware UIDs, `{ name, config }` objects, or functions.                                                                  |
| `request`, `response` | Zod schemas. See [Validation and sanitization](#validation-and-sanitization).                                               |
| `responseStatus`      | Success status for the OpenAPI document (`201`, `204`, ...). It does not change the status that the handler sends.          |

For a string handler, the generated scope is the handler prefixed with the module namespace, unless the handler already starts with it. In `src/api/article`, `article.find` gets the scope `api::article.article.find`. In the admin package, `admin.init` gets `admin::admin.init`. A scope set in the route wins. The scope has the same format as a Content API permission action, which is how the permission check matches a route.

## The route chain

[`compose-endpoint.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/server/compose-endpoint.ts) builds one `koa-compose` chain per route, in this order:

1. The route info middleware copies the route to `ctx.state.route`.
2. `authenticate` runs the auth strategies.
3. `authorize` calls `verify` on the strategy that authenticated the request.
4. The policies middleware runs each policy in order.
5. The route middlewares run in order.
6. The return-body middleware waits for the controller and sets `ctx.body` from its return value if `ctx.body` is still empty.
7. On a route created with `factories.createRoute` only, the parse middleware parses the request with the route's `request` schemas (see [Routes created with `factories.createRoute`](#routes-created-with-factoriescreateroute)). Other routes have no such step.
8. The controller action runs.

Strapi resolves the policies, the route middlewares and the controller action when it registers the route, not per request. Configuration errors show at boot, and the route chain does no registry lookup per request.

## Authentication and authorization

The `auth` container service ([`services/auth/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/auth/index.ts)) stores strategies by route type. A strategy has a `name`, an `authenticate(ctx)` function and an optional `verify(auth, config)` function. `@strapi/types` exports its type as `Modules.Auth.Strategy`. `register` infers the types of `auth.ability` and `auth.credentials` in `verify` from what `authenticate` returns. When a successful `authenticate` omits them, the service stores `ability: null` and `credentials: undefined`, so their types in `verify` include `null` and `undefined`. The inference covers every branch of `authenticate`, and works only when `authenticate` comes before `verify` in the strategy object. `verify` receives its config as `Modules.Auth.StrategyVerifyConfig`: its `scope` may be a single string, because core passes one when it calls `strapi.auth.verify` directly, so strategies normalise it with `castArray`.

`authenticate` does this:

- If `config.auth` is `false`, it calls the next middleware and sets nothing.
- Otherwise it tries the strategies registered for `route.info.type`, in registration order. `config.auth.strategies` can restrict them by name.
- If a strategy returns `authenticated: true`, it sets `ctx.state.isAuthenticated` and `ctx.state.auth = { strategy, credentials, ability }` and stops.
- If a strategy returns an `error`, it responds 401 with that error at once.
- If no strategy authenticates, it responds 401 `Missing or invalid credentials`.

`verify` skips routes with `auth: false`, throws `UnauthorizedError` when `ctx.state.auth` is empty, and otherwise calls the `verify` function of the strategy, if it has one.

### Content API

Two strategies are registered for `content-api`. The admin package registers `content-api-token` in its `register` function, which runs as an internal provider before plugins. The users-permissions plugin then registers `users-permissions`.

- **`content-api-token`** looks up the bearer token as an API token. Its `verify` allows every scope for a full-access token, only scopes that end with `find` or `findOne` for a read-only token, and the token permissions for a custom token.
- **`users-permissions`** validates a users-permissions JWT, loads the user and builds an ability from the role permissions. Without a token, it builds an ability from the permissions of the Public role. If the Public role has no permissions, it does not authenticate the request. Its `verify` requires `ability.can(scope)` for each scope. A route without a scope requires a logged-in user.

After `initRouting()`, `strapi.contentAPI.permissions.registerActions()` registers one action per controller action that a `content-api` route uses. When Strapi binds a controller action, it tags the function with the route type (the `Symbol.for('__type__')` property). The tag limits the actions in the Roles and API token settings to the actions that a Content API route can reach. The permission engine ignores a permission whose action is not registered.

### Admin API

The admin package registers two strategies for `admin`: `admin` validates a session access token, and `admin-token` validates an admin API token. Both set `ctx.state.user` and `ctx.state.userAbility`. The `admin` strategy has no `verify`, and `admin-token` only checks that the token exists and has not expired. The generated scope is not checked on admin routes.

Admin routes authorize with policies instead. Most admin routes list `admin::isAuthenticatedAdmin`. Routes that need an RBAC action also list `admin::hasPermissions` with that action. Plugins use their own policies, for example `plugin::content-manager.hasPermissions`. These policies read `ctx.state.userAbility`.

:::caution
`authorize` wraps the rest of the chain. When a later policy, middleware or controller throws `UnauthorizedError` or `ForbiddenError`, `authorize` replaces it with a generic 401 or 403 body and drops the message and details. `PolicyError` is the exception. It goes to `strapi::errors` with its message, so a policy can return a public reason.
:::

## Policies and route middlewares

|                   | Policies                                                                     | Route middlewares                                        |
| ----------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------- |
| Runs              | After `authorize`, before route middlewares                                  | After policies, before the controller                    |
| Signature         | `(policyContext, config, { strapi })`                                        | Koa `(ctx, next)`, made by `factory(config, { strapi })` |
| Result            | `true` or `undefined` continues. Any other value throws `PolicyError` (403). | Calls `next()`. Can act before and after the controller. |
| Name lookup       | Full name, or a short name resolved in the route plugin or API namespace     | Full UID only (`plugin::users-permissions.rateLimit`)    |
| Config validation | The policy `validator` runs when the route is registered                     | The factory runs when the route is registered            |

Use a policy for a yes or no decision. Use a route middleware when you need to change the request or the response.

## Controller resolution

For a string handler, `getAction` splits the string at the last dot into a controller name and an action name. It then looks up the controller in the `controllers` registry:

1. If `info.pluginName` is `admin`: `admin::<controller>`.
2. If `info.pluginName` is another plugin: `plugin::<pluginName>.<controller>`.
3. If `info.apiName` is set: `api::<apiName>.<controller>`.
4. If nothing matched: the controller name as a full UID. This is how core routes, which use `'<uid>.find'`, resolve.

If the action is not a function, the boot fails with `Handler not found "<handler>"`. Otherwise the route stores `controller[action].bind(controller)`. A function or array handler is used as is, gets no scope and no type tag.

The first registry `get` instantiates the controller. Because the route keeps the bound function, a `set` or `extend` on the controller after `initRouting()` does not change the mounted route. Change controllers in a `register` function, because `initRouting()` runs in the bootstrap phase before any `bootstrap` function. See [Container and registries](./03-container-and-registries.md) for the registry operations.

## Core controllers

`createCoreController(uid, cfg)` in [`factories.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/factories.ts) returns a controller factory. The factory builds the base controller for the content type, copies the base actions that `cfg` does not define, and sets the base controller as the prototype. A custom action can call the core action with `super.find(ctx)` and use `this.sanitizeQuery`, `this.sanitizeOutput` and `this.transformResponse`.

The collection type `find` action in [`core-api/controller/collection-type.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/core-api/controller/collection-type.ts):

1. calls `validateQuery(ctx)` and `sanitizeQuery(ctx)`;
2. calls `strapi.service(uid).find(query)`, where `uid` is the content type UID;
3. calls `sanitizeOutput(results, ctx)`;
4. returns `transformResponse(results, { pagination })`, which is `{ data, meta }`.

`create` and `update` also throw `ValidationError` when `body.data` is not an object, then call `validateInput` and `sanitizeInput` on `body.data`. `create` sets status 201. `delete` sets status 204 and returns nothing.

The core service (`createCoreService`) calls the Document Service: `strapi.documents(uid).findMany()`, `findOne()`, `create()`, `update()` or `delete()`. Its params default to `status: 'published'`, so the Content API reads published documents unless the query asks for drafts. For `create` and `update`, the same default makes the Document Service publish the document. The core service passes no auth to the Document Service. The route chain and the controller apply permissions before and after the call.

## Validation and sanitization

The core controller helpers call `strapi.contentAPI.validate` and `strapi.contentAPI.sanitize` ([`services/content-api/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/content-api/index.ts)), which wrap the functions in `@strapi/utils`. They pass `ctx.state.auth`, `ctx.state.route` and `api.rest.strictParams`.

- **`validateQuery`** checks `filters`, `sort`, `fields` and `populate` against the schema and throws `ValidationError` (400). It also rejects filters and sorts on relations whose target the caller cannot `find`. With `strictParams`, it rejects unknown top-level query keys. It rejects a plain-object operand on a scalar, JSON, relation, media or component attribute, `id` or `documentId`, or on an operator at the root of `filters`. It skips the operand of `$null` and `$notNull`: the database layer reads it as a boolean and rejects an object, so the caller still gets a 400. It searches `$not`, `$and` and `$or` operands at any depth, and rejects a plain object inside the value list of any other operator, such as `$in` or `$notIn`, an operator map included. When that object has only index keys, the message names the `strapi::query` `arrayLimit` (100 by default), because `qs` turns a longer list into such an object. It also rejects a `$and` or `$or` operand that is an object rather than a list, whatever its keys (indexes, attribute names or operators) and wherever it sits, including the operator map of an attribute, with the same `arrayLimit` message when the object has only index keys. It accepts such an object when it holds only empty objects, at any depth: it holds no condition, and sanitization and query conversion remove it. It does not check one inside a `$null` or `$notNull` operand, for the same reason as above. It also rejects a `$and` or `$or` list, or a single value, in the operator map of a scalar attribute, `id` or `documentId`, also under `$not`, because the database layer has no attribute level `$and` / `$or`. It leaves an operand with no condition in it, such as an empty list or `null`, as it was. In the operator map of a scalar attribute, `id` or `documentId`, also under `$not` and in the objects of a list given in its place, only operators are valid keys: a key named like an attribute of the model, `id` or `documentId` is an invalid key, and `sanitizeQuery` drops it, also from an object operand. The admin permissions manager (`createPermissionsManager`) applies the same rule to `filters`.
- **`sanitizeQuery`** returns a copy of the query without private fields, invalid keys and restricted relations. It always drops the database query engine keys `where`, `data`, `select`, `orderBy`, `offset` and `groupBy` (`RAW_DATABASE_QUERY_KEYS`), because callers spread the sanitized query into database calls; a route that declares one of these names as an extra query param still gets it back, validated by its schema. With `strictParams`, it also drops unknown top-level keys.
- **`validateInput`** rejects `id`, `documentId`, non-writable attributes, unknown attributes and restricted relations.
- **`sanitizeInput`** removes the same data instead of throwing.
- **`sanitizeOutput`** removes passwords, private attributes and relations that the caller cannot `find`.

Validation runs first, so a client gets a clear 400 for bad input. Sanitization then removes what the caller may not read or write. Plugins add steps through the `sanitizers` registry (`content-api.input`, `content-api.output`) and the `validators` registry (`content-api.input`).

The Zod schemas in `route.request` and `route.response` document a route. `createCoreRouter` builds them with `CoreContentTypeRouteValidator` from the content type schema, and `@strapi/openapi` uses them to generate the OpenAPI document. Strapi does not parse a request with them, except for two uses:

- The content API validators and sanitizers check the extra params added with `addQueryParams` and `addInputParams`, and accept those keys in strict mode. They cannot tell these params from the query keys and JSON root body keys that a route declares in `request`, so they check those too. A route created with `factories.createRoute` is the exception once it parsed the request (see [Routes created with `factories.createRoute`](#routes-created-with-factoriescreateroute)). They parse each key asynchronously when its schema can, on every route, so an asynchronous refinement runs. Earlier versions parsed synchronously: zod threw "Encountered Promise during synchronous parse" for an asynchronous refinement, and the request got a 500. This is the one change for routes not created with `factories.createRoute`.
- A route created with `factories.createRoute` parses its request with the schemas it declares (see [Routes created with `factories.createRoute`](#routes-created-with-factoriescreateroute)).

The query schemas check shapes only and leave attribute names to `validateQuery`. The body schemas check the type of each attribute and the rules the entity validator applies to drafts too: `max`, `maxLength` and enumeration values. The rules it applies on publish only stay with it: `min`, `minLength`, entry counts of repeatable components and dynamic zones, and the email format. `required` is the exception: the body schemas still apply it (see below). `fields`, `populate`, `sort` and `filters` accept `null`, which a bare `?populate` parses to. `fields`, `populate` and `sort` accept a string, a comma-separated list, an array, or an object for `populate` and `sort`. Sort directions are case-insensitive. `filters` accepts an object with any key, including relations, `id`, `documentId` and logical operators.

In bodies, booleans accept JSON booleans, numbers accept numeric strings of up to 100 characters in decimal or exponent notation (`1e3`, `1.0`), checked against `max` like JSON numbers, and big integers accept integer strings or integers, without `min` or `max` checks, as the entity validator applies none. A required attribute with a default can be omitted. An attribute with a `conditions.visible` rule is optional and nullable, and its `max`, `maxLength` and enumeration values are not checked either, because the entity validator skips every check while the rule hides it. The schema cannot evaluate the rule, so it still checks the attribute type. A non-required attribute accepts `null`, which clears the field, except a repeatable component or a dynamic zone: the entity validator rejects `null` for those. Relations and media accept IDs, objects with `documentId` (with an optional `locale`) or `id`, a list of those, and `connect`, `disconnect` and `set`. Inside those operations, a reference can also set `status` (`null` means no status, `published` the published version, and any other value the draft) and `position`. Relations and media are always optional, because the entity validator checks required relations and media only with `api.documents.strictRelations`. A single media also accepts an empty update, `{}` or `{ options }`, which keeps its file.

Input schemas carry no default values, so parsing a body adds no value. Parsing still drops keys: `body` and `data` are plain Zod objects, so unknown keys, private attributes and attributes that are not writable are removed from the result.

The body schemas do not follow every runtime rule. When the entity validator validates a draft version, it skips the `required` checks, but the body schemas still require those attributes, except that a required boolean accepts `null`.

The Document Service runs the entity validator on every write. See [Document write path](./05-document-write-path.md#validation).

Admin controllers do not use `strapi.contentAPI`. The content-manager controllers build a permission checker from `ctx.state.userAbility` and use it to sanitize the query and the output.

### Routes created with `factories.createRoute`

A route opts in to request parsing when it is created with `factories.createRoute` ([`factories.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/factories.ts)). The helper checks the schemas when it creates the route and returns the route with a `parseInput(ctx)` function that is not enumerable, so route listings, serialization and copies of the route do not carry it.

- With a function handler, the helper wraps the handler. The wrapper puts the parsed request on `ctx.input`, then calls the handler. Strapi generates no scope for a function handler. Unless the route sets `config.auth.scope` or a policy, any logged-in `users-permissions` user and any full-access API token pass, and read-only and custom API tokens get a 403.
- With a string handler, the route keeps the scope Strapi generates from the handler name (see [Route config](#route-config)). The controller action reads the parsed request, typed, with `await route.parseInput(ctx)` and the route it imports from the routes file.

Declaring `request` enforces it, whatever the handler kind. `createRoute` gives the route its parse middleware under a symbol key (`Symbol.for('strapi.route.parseInput')`). The key is enumerable, so a copy of the route made with a spread (`{ ...route }`), `Object.assign()` or `_.cloneDeep()` keeps it, and route listings and JSON do not show it. `_.merge()`, `_.defaultsDeep()` and `_.pick()` drop it: on such a copy with a string handler, a request that does not match reaches the action. `compose-endpoint` adds the middleware right before the handler, after the policies and the route middlewares (step 7 of [the route chain](#the-route-chain)). A request that fails authentication gets its 401 or 403 before any 400, and a request that fails the parse never reaches the handler, even when a controller action never calls `parseInput`.

The route parses a request once. `createRoute` caches the result per request, keyed on the Koa request (`ctx.request`): the function handler wrapper and `parseInput` return the result of the parse the route chain ran. Called before the route chain parse, for example by a route policy with its policy context, `parseInput` parses, and the route chain reads that result. A policy context copies the own properties of the Koa context, so it shares `request`, `params` and `state` with it, but it has no `query` getter: the parser reads `ctx.request.query`. Called outside the route chain, for example in a test that calls the action directly, `parseInput` parses. The parser in [`services/server/validated-input.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/server/validated-input.ts) works as follows:

- `createRoute` builds it once, from the `request` the route declares. Registration then replaces `route.request` to merge the params of `addQueryParams` and `addInputParams`: these params are documented, but the parser does not see them. They are not required and not in the parsed request. Read them from `ctx.query` and `ctx.request.body`.
- It strips unknown `params` and `query` keys and coerces only what the schema coerces.
- It chooses the body schema by the request media type, without its parameters. Body keys are written as the media type alone, such as `application/json`: `createRoute` throws for `application/json; charset=utf-8`. A request without a body, or with an empty one, parses an `undefined` body with the first declared schema. A body of an undeclared media type gets a 415. A route that declares no body has no `body` in the parsed request.
- `strapi::body` (koa-body) parses the bodies of POST, PUT and PATCH requests only, unless its `parsedMethods` config adds other methods. On a GET, HEAD or DELETE route with the default config, a body that the request sends reaches the schema as `{}`.
- It runs asynchronous refinements, and so do the content API sanitize and validate helpers when they check a route's extra keys. On failure, it rejects with a `ValidationError` (400) whose `details.errors[].path` starts with `params`, `query` or `body`. `details.errors` lists the first 100 issues, and `details.total` counts them all when there are more. When zod overflows the stack while it collects the issues (from about 120,000), the error has one root issue, "Too many validation errors". Bounding arrays with `.max()` avoids both: zod checks the length before it parses the items.

The parsed request is validated, not sanitized. A value the schema accepts can still be one that `sanitizeInput` removes, such as `id` in a loose object. Sanitize it before it reaches the Document Service, for example with `this.sanitizeInput` in a core controller action.

Once the handler read the parsed request (`ctx.input` or `parseInput`), the content API sanitize and validate helpers accept its declared query keys, and its declared JSON root body keys when the request body is JSON, and do not parse them a second time. A second parse would fail on a value that its schema transformed, such as the boolean that `z.stringbool()` returns. The JSON root body keys are the keys of the `application/json` object schema, also when `.optional()`, `.nullable()` or `.default()` wraps it, and the helpers accept them in strict mode even when the content type has no such attribute. A form or multipart request is parsed with the schema of its media type, so the helpers parse the keys of the JSON schema in it again. The function handler wrapper and `parseInput`, also when a route middleware or a policy calls it, record the declared query schemas, and the JSON body schema for a JSON request, on `ctx.state.route`, the copy of the route that `compose-endpoint` builds for each request, with `markRequestAsParsed` ([`content-api-route-params.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/utils/src/content-api-route-params.ts)). The record is a symbol key, so route listings and JSON do not show it, and it never reaches the registered route. The helpers leave the values of the declared keys as they are: `this.sanitizeQuery(ctx)` reads `ctx.query`, so it returns the raw strings of these keys. Read them from the parsed request. The helpers still check the params added with `addQueryParams` and `addInputParams`. Two limits:

- The record covers the request, not a value. After the parse, the helpers skip the declared keys in any object they receive with this route, also in an object that the action builds itself, and in `body.data`, which core actions hand to `sanitizeInput`. The route validated a declared root key such as `body.notify`, not `body.data.notify`, so a `notify` key in `body.data` keeps its value. The content type sanitizers and validators of the helpers still run, and so does the Document Service validation when the action writes the value.
- No `parseInput`, no record. The parse that the route chain runs records nothing: a controller action that never calls `parseInput` can only hand the helpers raw values, which the helpers then parse as on any other route. The route chain already rejected an invalid declared value with a 400, so the helpers coerce valid ones, such as `'5'` for `z.coerce.number()`. A declared key then parses up to 3 times per request: once in the route chain, then once in each helper, such as `validateQuery`, then `sanitizeQuery`. A refinement with a cost or a side effect runs each time.

`createRoute` also throws when:

- a `params`, `query` or form body schema can never parse a string, such as `z.number()`, `z.coerce.boolean()` or `z.bigint()`;
- a `params` schema is an array, object, record, tuple, map or set schema: `@koa/router` sets every path parameter as a string;
- a part is not a record of zod 4 schemas, such as a `z.object()` in place of `params`, or a zod 3 schema;
- a body media type is not exact (such as `application/*`), or `strapi::body` does not parse it (such as `application/xml`). It parses JSON types, forms, multipart and `text/*`;
- a `params` key has no `:name` parameter in the route path;
- a schema holds a `z.file()`: koa-body puts uploaded files on `ctx.request.files`, not in the body;
- OpenAPI cannot convert a schema (such as `.transform()`).

The check stops at the cycle of a recursive schema written with getters, and checks every option of a union, even when options share a schema.

`ctx.params`, `ctx.query` and `ctx.request.body` keep their raw values. Routes not created with the helper are not parsed, and their route chain has no parse step. For them, only the content API helpers change: they run an asynchronous refinement of a route param (see [Validation and sanitization](#validation-and-sanitization)).

App code imports `z` from `@strapi/strapi` or from `@strapi/utils`: both are the zod that the parser and `@strapi/openapi` use, and `@strapi/strapi` re-exports the one of `@strapi/utils`. With pnpm, which does not let app code import a dependency of a dependency, import it from `@strapi/strapi`, or add `@strapi/utils` to the app's dependencies at the version of `@strapi/strapi`.

## Response and errors

A controller writes the response in one of three ways:

- It returns a value. The return-body middleware sets `ctx.body` if it is empty.
- It sets `ctx.body` and `ctx.status`.
- It calls a helper: `ctx.send(data, status)`, `ctx.created(data)`, `ctx.deleted(data)`, or an error helper such as `ctx.badRequest(message, details)` or `ctx.notFound()`. Strapi generates one error helper per 4xx and 5xx status of `node:http`.

The `strapi::errors` middleware in [`middlewares/errors.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/middlewares/errors.ts) handles the rest:

- If no middleware set a status, it responds 404.
- An `ApplicationError` from `@strapi/utils` gets its status from its class: `UnauthorizedError` 401, `ForbiddenError` and `PolicyError` 403, `NotFoundError` 404, `PayloadTooLargeError` 413, `RateLimitError` 429, `NotImplementedError` 501, and 400 for the others, such as `ValidationError`.
- An `http-errors` error keeps its status.
- A database input error from `@strapi/database` (`InvalidBooleanError`, `InvalidDateError`, `InvalidDateTimeError`, `InvalidTimeError` or `InvalidRelationError`) answers 400 as a `ValidationError` and is not logged. These errors reach the middleware from routes that call `strapi.db.query` directly, for example `filters[flag][$eq]=no` on a boolean. The list is in [`utils/database-input-errors.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/utils/database-input-errors.ts).
- Any other error is logged. If it carries a 4xx status, the status and message are kept. Otherwise the response has a generic message and status 500 (or the 5xx status of the error), so internal details do not leak.

`strapi::errors` and the error helpers on `ctx` write the same body: `{ data: null, error: { status, name, message, details } }`. A controller that sets `ctx.body` directly can use another shape.

## Related

- [Server lifecycle](./02-server-lifecycle.md)
- [Container and registries](./03-container-and-registries.md)
- [Extension points](./04-extension-points.md)
- [Document write path](./05-document-write-path.md)
- [Sessions and JWT](./08-authentication.md)
- [Glossary](./11-glossary.md)
- [`@strapi/core` package](../packages/core/core/index.md)
- [`@strapi/strapi` package](../packages/core/strapi/index.md)
- [`@strapi/admin` package](../packages/core/admin/index.md)
- [`@strapi/plugin-users-permissions` package](../packages/plugins/users-permissions/index.md)
- [`@strapi/utils` package](../packages/core/utils/index.md)
