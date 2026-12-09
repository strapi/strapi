---
title: TypeScript
description: 'TypeScript usage conventions and guidelines for Strapi codebase.'
---

This guide covers how the monorepo's server packages use registered contracts. Strapi packages
publish service, controller, policy, middleware, and config contracts through the global `Strapi.Registries`
namespace. Contracts only change lookup types in strict mode, which applications enable with the
`@strapi/strapi/strict-types` entry. Without strict mode, the `@strapi/types` and `@strapi/strapi`
types must stay those of the previous release.

## Strict types in applications

Strict types are opt-in. The TypeScript templates of `create-strapi-app` write
`config/typescript.ts` with strict types off, and an application turns them on by setting
`strictTypes: true`:

```ts
// config/typescript.ts
import type { Core } from '@strapi/strapi';

const config: Core.Config.TypeScript = {
  // Set to true to turn strict types on
  strictTypes: false,
  // With a license, list its features (e.g. 'sso') to type their license-gated contracts
  // licensedFeatures: [],
};

export default config;
```

- Strict types stay off unless the application sets the flag to `true`: a new application gets
  `strictTypes: false`, and one without `typescript.strictTypes`, such as one created before this
  release, keeps strict types off.
- With the flag, `strapi develop` and `strapi ts:generate-types` also generate
  `types/generated/strict.d.ts`, `plugins.d.ts`, and the application's service, controller, policy
  and middleware registries. Read
  [Strict service contracts](../packages/core/types/type-system/02-concepts/03-public-registry.mdx#strict-service-contracts-typescriptstricttypes).
- Keep `types/generated` in the application program: without `strict.d.ts`, the program
  type-checks without strict types and reports no error. Type generation warns when the
  application tsconfig leaves the strict files out and still writes them, in every command that
  generates types
  ([typescript-utils, strict opt-in](../packages/utils/typescript/index.md#strict-opt-in),
  [`strapi develop`](../packages/core/strapi/commands/02-develop.md#how-it-works)).
- A frontend or a types-only package includes `contentTypes.d.ts` and `components.d.ts`, and is
  typed as without strict types unless it also includes `strict.d.ts`. Read
  [Frontends and types-only packages](../packages/core/types/type-system/02-concepts/03-public-registry.mdx#frontends-and-types-only-packages).
- To turn strict types off again, set `strictTypes: false` or remove the key. The next type
  generation removes the strict files that Strapi generated, and the types are those of the
  previous release. A value that is not a boolean fails type generation with a `ValidationError`.
- Code that must compile with strict types on and off, such as a plugin or a library, cannot rely
  on what only strict types give it. Compile it in both modes. The differences seen so far:
  - Callback parameters. With strict types on, the contracts type them by context. With strict
    types off, the services are `any`, so the template's `strict: true` reports each unannotated
    parameter (TS7006, TS7031). Annotate them.
  - Policy references. With strict types on, `{ name }` compiles when the policy's config is
    optional. With strict types off, the object form requires `config` (TS2322). Write the name
    alone, or `{ name, config: {} }`.
  - Results. With strict types on, a populated to-many relation is an array. With strict types off,
    it is possibly `null` or `undefined` (TS18049). Write `(author.mentees ?? []).length`. Other
    result types differ the same way: read [Document results](#document-results).

### Strict errors fail the build

The template `tsconfig.json` sets `noEmitOnError`, and `strapi build` compiles the server with
diagnostics enabled ([`node/build.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/strapi/src/node/build.ts)).
`strapi develop` runs the same compilation after it generates types
([`node/develop.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/strapi/src/node/develop.ts)).
With strict types, a lookup, route or config that the registered contracts reject is a type
error, so it stops both commands.

### Licensed features

An application that runs with a license lists its features in `licensedFeatures`. Without the
list, every license-gated contract is `undefined`. Code that guards a gated lookup with `?.` or
`if` then fails: the check narrows the lookup to `never`, e.g. TS2339 "Property
'getAssignedWorkflow' does not exist on type 'never'". Read
[License-gated contracts](#license-gated-contracts).

Type generation follows `licensedFeatures`, never the license it boots with. When the two
disagree, it logs a warning (in `strapi ts:generate-types` and in `strapi develop`) and generates
the same files:

- The boot license includes a feature that the list lacks: its contracts are typed `undefined`.
  Add the feature to `licensedFeatures`.
- The list names a feature that the boot license lacks: its contracts are typed, but they are
  `undefined` at runtime.

### Plugins without contracts

Lookups of a plugin that publishes no contracts resolve to `unknown`. This is intended, and Strapi
does not infer contracts from a plugin's runtime. It covers:

- Local plugins (`src/plugins/*`) and third-party plugins whose server declaration
  (`<package>/strapi-server`) does not augment `Strapi.Registries`. Type generation reads the
  application's `src/api` and `src/` modules, never the code of a plugin.
- Users-permissions, which is JavaScript, until
  [#27928](https://github.com/strapi/strapi/pull/27928) adds its contracts.

A lookup stays `unknown` until the plugin publishes contracts. Until then, pass the type
explicitly. For a name without a contract, both lookups return the type argument:

```ts
const service = strapi.service<MyService>('plugin::my-plugin.my-service');
const sameService = strapi.plugin('my-plugin').service<MyService>('my-service');
```

With strict types, a type argument on a name with a registered contract must extend that contract:
the contract itself, a subtype with more members, or `NonNullable` of a license-gated contract. The
lookup then returns the type argument. Any other type argument does not replace the contract: the
lookup returns `Core.TypeArgumentOnRegisteredName<name>`, and its first use fails with the message
`the type argument must extend the registered contract of <name>`. This applies to the `service`,
`controller`, `policy` and `middleware` lookups of `strapi`, `strapi.plugin(name)` and
`strapi.api(name)`. TypeScript does not infer the name of a call that has a type argument, so the
error is on the first use of the result, not on the call:

```ts
// Error on `.other`: the type argument must extend the registered contract of plugin::i18n.locales.
strapi.plugin('i18n').service<OtherService>('locales').other();
// Compiles: the type argument extends the registered contract.
strapi.plugin('i18n').service<LocaleService & { audit(): void }>('locales').audit();
// Without the type argument, the registered contract applies.
strapi.plugin('i18n').service('locales').find();
```

A name without a registered contract takes any type argument. A type argument that depends on a type
parameter, as a `getService` helper forwards one, keeps the lookup's own signature. Without strict
types, the lookups are develop's: the root lookups refuse a type argument, and the plugin lookups
return it.

A type argument of `any` satisfies the constraint: `any` extends every contract, so the lookup
returns `any`. This is kept on purpose. GraphQL's own lookups pass `any`
(`strapi.plugin('graphql').service<any>('constants')`) so that their published types stay
develop's `any`. Do not add new `any` type arguments: pass the contract, or a subtype of it.

Every bundled plugin with server services or controllers publishes their contracts: Admin, Content
Manager, Content Releases, Content-Type Builder, Email, Review Workflows, Upload, Documentation,
GraphQL, i18n and Sentry. Users-permissions publishes only its config and its `rateLimit`
middleware while it is JavaScript, so its services and controllers keep the type argument.

When a call does not match a registered contract, fix the call or the contract. For example, the
Content-Type Builder's `schema.updateSchema` contract takes the payload after its controller's
validation, which defaults `options` and `pluginOptions` to `{}`: a type argument whose
`updateSchema` omits them does not extend the contract, so a plugin that calls the service directly
fills them in. With the defaults filled in, the contract accepts a direct call, including
a created content type, whose uid no schema registers yet.

The packages of this monorepo declare their contracts by hand (`*Contract` types), and lookups use
these declared contracts first. A plugin author publishes contracts the same way: read
[Declaring a package's contracts](#declaring-a-packages-contracts).

Routes are the exception to `unknown`. With strict types, route configs
(`factories.createCoreRouter`, `Core.RouterInputFor`, `Core.RouteConfigFor`, and `Core.RouterInput`,
`Core.RouteInput` and `Core.RouteConfig`) accept registered policy and middleware names only, so they reject a name of a plugin without contracts, such as
`plugin::reviews.has-header`, although the runtime resolves it. This is intended: the types cannot
tell an undeclared plugin from a typo, such as `plugin::content-manger.hasPermissions`, which fails
only at startup. Declare the names instead, then routes accept them and check their config.

A local plugin declares its policies and middlewares in `PackagePolicies` and `PackageMiddlewares`,
in `server/src/types/`, and re-exports that module from its server entry, as a published plugin
does ([Declaring a package's contracts](#declaring-a-packages-contracts)). Without the re-export,
the names stay rejected and type generation does not warn.

```ts
// src/plugins/reviews/server/src/types/index.ts
import type hasHeader from '../policies/has-header';
import type isModerator from '../policies/is-moderator';
import type rateLimit from '../middlewares/rate-limit';

declare global {
  namespace Strapi {
    namespace Registries {
      interface PackagePolicies {
        // A handler function: the config is its second parameter.
        'plugin::reviews.has-header': Parameters<typeof hasHeader>[1];
        // A `{ name, validator, handler }` policy: read the config from its handler.
        'plugin::reviews.is-moderator': Parameters<typeof isModerator.handler>[1];
        // A handler without a config parameter: write `undefined`.
        'plugin::reviews.is-open': undefined;
      }
      interface PackageMiddlewares {
        // A middleware factory: the config is its first parameter.
        'plugin::reviews.rate-limit': Parameters<typeof rateLimit>[0];
      }
    }
  }
}

export {};
```

```ts
// src/plugins/reviews/server/src/index.ts
export type * from './types';
```

- The application template excludes `src/plugins/**` from its program. The declaration reaches the
  application through `types/generated/plugins.d.ts`, which imports the built server declaration
  of each enabled plugin, local ones included (`dist/server/…/index.d.ts`). Generate types once
  after the first plugin build. After that, a plugin build (or `strapi-plugin watch`) is enough:
  `plugins.d.ts` already imports the entry.
- A JavaScript plugin emits no declaration. It declares the names in a hand-written
  `strapi-server.d.ts` at its root, or in the file that `exports['./strapi-server'].types` names, as
  `@strapi/plugin-users-permissions` does (`types/strapi-server.d.ts`).
- The application program does not check the plugin's own router, and the plugin's program has
  strict types off. To check its route configs, relative policy names included, the plugin turns
  strict types on in its program with `server/src/registries.ts`
  (`import type {} from '@strapi/strapi/strict-types';`), and types its router with
  `satisfies Core.RouterInputFor<Controllers, 'plugin::reviews'>`. That program sees the plugin's
  contracts and the bundled ones, not the application's. A published plugin excludes the file from
  `tsconfig.build.json` ([Strict mode in the monorepo](#strict-mode-in-the-monorepo)).

The application declares a name in `AppPolicies` and `AppMiddlewares` when the plugin cannot: a name
it adds to a plugin through `src/extensions`, a third-party plugin that publishes no contracts, or a
local plugin that is not built yet. Type generation writes `types/generated/policies.ts` and
`middlewares.ts` from `src/policies`, `src/middlewares` and `src/api` only, and the interfaces
merge. Write the declaration in a `.ts` file of the application program, with `export {}`, and type
the config inline:

```ts
// types/plugin-contracts.ts
declare global {
  namespace Strapi {
    namespace Registries {
      interface AppPolicies {
        'plugin::ratings.is-rater': { public?: boolean };
      }
      interface AppMiddlewares {
        'plugin::ratings.audit': { level?: 'info' | 'warn' };
      }
    }
  }
}

export {};
```

- Do not use a `.d.ts` file: the template sets `skipLibCheck`, which hides its errors. Without
  `export {}`, `declare global` fails (TS2669) and the declaration is dropped, so the names stay
  rejected. An import that does not resolve makes the config `any`, so any config compiles.
- Do not import a plugin's source to type the config: the import adds the plugin's source to the
  application program, which then compiles it.
- An application entry replaces the plugin's entry for the same name. When the plugin publishes
  its own contract, remove the application entry.
- The declaration types the names only. The runtime still needs the plugin built.

A route config rejects every name the registries do not hold, so declare every policy and
middleware that a route names. Declaring them changes no other lookup: the services, controllers
and config of the plugin stay `unknown` until it declares them. The consumer test of
`tests/types/registries/fixtures/local-plugin-contracts.ts` covers the accepted names, the config
checks, the typos in the plugin part and in the name part, and the path through `plugins.d.ts`
with a built local plugin (`fixtures/local-plugin/`).

A plugin's `provider` (`strapi.plugin(name).provider`) is the exception: it has its own registry.
Without a registered provider type it is `unknown`, as every member the plugin object does not
declare. Read [Plugin providers](#plugin-providers).

The `services` map of the admin module, `strapi.admin.services`, holds the raw entries of
`@strapi/admin/strapi-server`, such as the `homepage` and `debug-dump` factories, not the services
registered under `admin::`. With strict types, its values are `unknown`: read an admin service
through `strapi.service('admin::<name>')`, which resolves its contract.

With strict types, `strapi.admin.contentTypes` holds the schemas as `@strapi/admin` declares them
(`{ schema }`), without `uid`, `modelType`, `modelName` or the attributes the registry adds, such
as `createdAt`. Read the registered schema with `strapi.contentType('admin::<name>')`.

### Plugin providers

A package that sets a provider on its plugin registers its type in `PackagePluginProviders`, keyed
by plugin name. With strict types, `strapi.plugin(name).provider` resolves to that type. Email
registers `EmailProvider`.

Email sets its provider in its `bootstrap` function. During `register`,
`strapi.plugin('email').provider` is `undefined`, although its type says `EmailProvider`. Read it
from the application's `bootstrap` function on: a plugin's `bootstrap` can run before email's.

A custom provider can have members that the package type lacks, such as an `outboxPath()` function.
The application declares its own type in `AppPluginProviders`, which replaces the package entry.
Extend the package type to keep its members:

```ts
import type { EmailProvider } from '@strapi/email/strapi-server';

interface OutboxProvider extends EmailProvider {
  outboxPath(): string;
}

declare global {
  namespace Strapi {
    namespace Registries {
      interface AppPluginProviders {
        email: OutboxProvider;
      }
    }
  }
}
```

`strapi.plugin('email').provider.outboxPath()` is then a `string`. Do not add the plugin to
`PackagePluginProviders` instead: the package already declares that key, and a second declaration
fails with TS2717. Without strict types, `provider` stays `any`.

The import needs `@strapi/email` in the application's dependencies, at the version of
`@strapi/strapi`: a created application lists only `@strapi/strapi`, which depends on it. npm
hoists it, but under the isolated layout of pnpm the import fails with TS2307 until the
application adds it.

Upload registers `UploadPluginProvider`: the provider as the plugin wraps it, not the object that
the provider module's `init` returns. Every method is async and receives two arguments only, and
`isPrivate`, `getSignedUrl`, `checkFileSize` and `extend` are always present. A provider implements
`upload`, `uploadStream` or both, so check that the method exists before calling it.

An application writes its upload provider with `factories.createUploadProvider`, which checks the
module against the provider contract, with or without strict types. A provider package uses
`satisfies Providers.Upload.Factory<Options>` instead, with `@strapi/types` as a type-only dev
dependency. Read
[Typing a provider](../packages/core/upload/01-backend/00-providers.md#typing-a-provider). To call
the provider's own members through `strapi.plugin('upload').provider`, declare
`UploadPluginProviderOf<typeof module>`. It checks the module against the contract too, and adds
those members as the plugin wraps them:

```ts
import { factories } from '@strapi/strapi';
import type { UploadPluginProviderOf } from '@strapi/upload/strapi-server';

const cdnProvider = factories.createUploadProvider({
  init(options: { baseUrl: string }) {
    return {
      async uploadStream(file) {
        file.url = `${options.baseUrl}/${file.hash}${file.ext}`;
      },
      async delete() {},
      purge(path: string): boolean {
        return path.startsWith('/');
      },
    };
  },
});

declare global {
  namespace Strapi {
    namespace Registries {
      interface AppPluginProviders {
        upload: UploadPluginProviderOf<typeof cdnProvider>;
      }
    }
  }
}

export = cdnProvider;
```

`strapi.plugin('upload').provider.purge('/images')` is then a `Promise<boolean>`: the plugin wraps
each function member in an async function that forwards its first two arguments. A required first
argument stays required, and the second defaults to the member's `actionOptions`. Members that are
not functions are not exposed. A provider package works the same:
`UploadPluginProviderOf<typeof awsS3>`, with `import type awsS3 from '@strapi/provider-upload-aws-s3'`.
The import of `@strapi/upload` needs it in the application's dependencies, like `@strapi/email`
above.

### GraphQL internal helpers

The GraphQL plugin registers contracts for its internal helper services, such as `builders`,
`internals` and `utils` (`packages/plugins/graphql/server/src/types/index.ts`). With strict types,
`strapi.plugin('graphql').service(name)` resolves to them, and the Nexus definitions and GraphQL
values they pass are `unknown`, e.g. the result of `utils.mappers.graphQLFiltersToStrapiQuery`. A
plugin that reads them narrows each value. Precise types are planned. `builders.get` and
`mappers.strapiScalarToGraphQLScalar` keep develop's `any`. Without strict types, the lookups keep
their develop types.

### Permission action IDs

With strict types, the permission actions named in typed configs, such as the `actions` of
`admin::hasPermissions`, accept declared IDs only. An application declares the IDs it registers
from its `as const` action list with `Core.PermissionActionsOf`. Read
[Permission action contracts](#permission-action-contracts).

### Database lifecycles

With strict types, a content type's `lifecycles.ts` checks its hooks with
`satisfies Core.Lifecycles<'<uid>'>`, and `strapi.db.lifecycles.subscribe` types the hooks of a
subscriber by its `models`. Each hook receives the event of its action, typed from the model's
registered schema. A subscriber on several models receives the union of their events. Values that
the caller passes, in `params.data` and `params.where`, stay `unknown`. In both modes, a hook
returns nothing: the runtime awaits it and ignores any result, so a hook that returns a value is a
type error. Read [Lifecycles](../packages/core/database/04-lifecycles.md#with-strict-types).

### Routes of loaded plugins and APIs

With strict types, `strapi.plugin(name).routes` and `strapi.api(name).routes` are typed as they are
in every lifecycle phase:

- Until Strapi registers the routes, in the bootstrap phase before the `bootstrap` function of
  plugins and APIs, they are what the module declared: router objects, or router factories, which
  have no routes unless they expose them as `.routes` (`createContentApiRoutesFactory` does). From
  then on, each router is a router object, built from its factory if needed.
- A plugin may declare its routes as one array, and an API router file may export an array of
  routes. Arrays stay arrays in every phase.
- A plugin router file may also export an array of routes, e.g. `routes: { list: [route] }`. That
  entry is the array until Strapi registers the routes, then the admin router built from it, under
  the plugin prefix.
- Routes are `Core.RouteInput`: `route.info` is set only when Strapi registers the route.

Read the routes of a router with `routesOf` from `@strapi/utils`, which returns an array of routes as
is and never calls a factory. Check `Array.isArray(plugin.routes)` first for a plugin, and narrow a
router with `Array.isArray` and `isBuiltRouter` before reading its `type` or `prefix`. A router
object may have no routes, e.g. when an API router file exports `{}`: `routesOf` returns `[]` for
it. Read [The HTTP request path](../architecture/06-http-request-path.md) for when the routes are
registered.

### The server router

With strict types, `strapi.server` resolves to `Modules.Server.StrictServer`: `router`,
`listRoutes()`, and the `listRoutes`, `use` and `mount` methods of `server.api(name)` use the
`@koa/router` 12 types written in `packages/core/types/src/modules/server.ts`
(`Modules.Server.Router`, `RouterLayer`, `RouterMiddleware`). Router code that does not fit them is
a type error, such as a value that is not a middleware, or a middleware passed to `use`, `register`
or `param` that requires a context the router does not provide. A route method (`get`, `post`, ...)
infers the extra context of its handler, as `@types/koa__router` does, so the same handler compiles
there. In a middleware of `strapi.server.router` or of `strapi.server.api(name).use`, `ctx.params`
is `Record<string, string>`. `Modules.Server.Router` and the other `Modules.Server.Router*` types are
public: `Modules.Server.Router` is the `@koa/router` instance that `strapi.server` serves requests
with, not `Core.Router`, which is a route configuration that Strapi registers on it. Without strict
types, `strapi.server` is `Modules.Server.Server`, which keeps the `@types/koa__router` types: an
application that does not install them gets a router that accepts any value with
`skipLibCheck: true` (the template default).

With `skipLibCheck: false`, an application that enables TypeScript's `strict` option (or
`noImplicitAny`) and does not install `@types/koa__router` gets TS7016 ("Could not find a
declaration file for module '@koa/router'"), with strict types on or off: `modules/server.ts`
imports `@koa/router` for `Server` and `API`. Read
[Strapi server](../api/strapi-server.mdx#strapiserverrouter).

### Request input is not covered by strict types

Strict types check the contracts that code calls, not the request data that it passes. The Koa
context keeps its types in both modes:

- `ctx.request.body`, `ctx.params` and `ctx.state.user` are `any`, except `ctx.params` in a
  middleware of `strapi.server.router` or of `strapi.server.api(name).use` with strict types, which
  is `Record<string, string>` (read
  [The server router](#the-server-router)). Request data passes every strict contract unchecked:
  `service.create({ data: ctx.request.body.data })` compiles, while a wrong literal, such as
  `{ data: { title: 1 } }`, is a type error.
- `ctx.query` is the index signature of the `qs` parse result. Passed as is, as in
  `findMany(ctx.query)` or `service.find(await this.sanitizeQuery(ctx))`, it gives the open result
  (see [Document results](#document-results)). A spread, as in
  `findOne({ ...ctx.query, documentId })`, drops the index signature: the result then follows the
  literal keys only, not the `status` or `populate` that the client sends. Document Service methods
  that need a `documentId` always take such a spread.

Parse or validate request input before passing it on, and sanitize it: with strict types,
`sanitizeInput` returns the type of its data, so its result passes on where the raw body does. Typed
request input will come through opt-in helpers in a later release. Strict contracts are beta, and a
minor release can tighten them.

### Database queries are not covered by strict types

Known gap: `strapi.db.query(uid)` keeps its types in both modes. It takes any `string` as `uid`, and
its inputs (`where`, `filters`, `select`, `populate`, `orderBy`, `data`) and results (`findOne`,
`findMany`, `findWithCount`, `create`, …) are `any`. A wrong attribute name or a misspelled uid
compiles, and the rows it returns pass every strict contract unchecked.

Read and write content with the Document Service (`strapi.documents(uid)`), which strict types
check (see [Document results](#document-results) and
[Document write inputs](#document-write-inputs)). Code that must use `strapi.db.query` types its
results itself, as package contracts do (see [Service contracts](#service-contracts)). Typing the
query engine is a design of its own, out of the scope of strict types.

## Strict mode in the monorepo

Strapi's server packages type-check in strict mode. The shared `tsconfig/server.json` preset
loads only the switch, `@strapi/types/strict`. It does not load `@strapi/strapi/strict-types`,
which is the application entry. No published source imports the switch.

Published declarations are emitted **without** the switch. Each server package's
`tsconfig.build.json` extends `["./tsconfig.json", "tsconfig/declarations.json"]`, and the second
preset resets `types` to `["node", "jest"]`. Inferred types in `dist/**/*.d.ts` then resolve as
applications without strict mode see them, instead of freezing strict-mode results (registered
contracts, strict lookups). Package sources must therefore compile in both modes:

- Root lookups (`strapi.service()`, `strapi.controller()`, `strapi.middleware()`,
  `strapi.policy()`) take a type argument only in strict mode. Cast the result to the contract
  instead, with a comment that says why: `strapi.service(uid) as MyService` (read [Casts](#casts)).
  Plugin-scoped lookups (`strapi.plugin(name).service<T>()`) are generic in both modes. On a
  registered name, strict mode accepts only a type argument that extends the registered contract,
  such as the owner's contract type or `NonNullable` of a license-gated one.
- Packages whose `registries.ts` imports `@strapi/strapi/strict-types` (plugins) exclude it from
  `tsconfig.build.json`, since it turns strict mode on.
- `yarn test:ts` keeps checking the sources in strict mode, and the strict-off parity checks
  (`tests/types/strict-off-parity`) compare the published types with develop.

A package's own contracts come from its `src/` directory. A package that looks up another
package's services, controllers, policies, or config loads that package's contracts from
`server/src/registries.ts`:

```ts
// packages/core/content-releases/server/src/registries.ts
// Contracts of the packages this package looks up. Each import must be a declared dependency.
import type {} from '@strapi/admin/strapi-server';
import type {} from '@strapi/content-manager/strapi-server';
```

This file makes each package's program follow its dependency graph. Nx builds a package's
dependencies before the package, so `yarn build`, `yarn test:ts`, and cached Nx results check
the same contracts. Follow these rules:

- Import only packages listed in `dependencies` or `peerDependencies`. The Oxlint rule
  `strapi-registries/declared-dependencies` enforces this. An undeclared package still resolves
  through workspace hoisting, but Nx does not build it first, so the result depends on the state
  of its `dist/`.
- Packages under `packages/core/` import each provider's `strapi-server` entry. Packages under
  `packages/plugins/` that depend on `@strapi/strapi` can import `@strapi/strapi/strict-types`,
  as an application does.
- Keep the file a `.ts` source file. A missing provider declaration then fails with TS2307. In a
  `.d.ts` file, `skipLibCheck` hides that error and the registry is silently empty.
- Do not map a package's own `strapi-server` entry with `paths`. The package already includes its
  contracts from `src/`, and loading its own `dist/` fails with TS5055.
- When code starts to look up a package that is not in the file yet, add the import. Without it,
  the lookup resolves to `unknown`.

Declaration emit erases these imports, so the file publishes nothing. Applications load the same
contracts through `@strapi/strapi/strict-types` or generated types.

[Decision: global type registries](./05-typescript-registries-decision.md) explains why contracts
use the global `Strapi.Registries` interfaces and `registries.ts` files, and lists the alternatives.

### Casts

A cast that silences a strict error hides a disagreement between the code and its contract. Find
which side is wrong from runtime evidence, such as a test or a recorded run that reads the real
value, then fix the contract or the code, or leave the member untied (read
[Checking an implementation against its contract](#checking-an-implementation-against-its-contract)).
Do not use `as unknown as`, `@ts-expect-error` or a non-null assertion (`!`) to make a strict error
go away.

These casts are accepted. Write a comment that says why next to each new one:

- A lookup whose type differs between the two programs. A root lookup in package code takes a type
  argument only with strict types, and the declaration build runs without them. Cast it to the
  contract its owner registers, also when the owner is another package:

  ```ts
  // Root lookups are untyped without strict types: bind the result to the owner's contract.
  const contentTypes = strapi.service(
    'plugin::content-manager.content-types'
  ) as Strapi.Registries.PackageServices['plugin::content-manager.content-types'];
  ```

  `Core.ServiceFor<uid>` is `Core.Service` without strict types, so a cast to it does not type the
  declaration build. When an exported function returns a type read from another package, write its
  result type, e.g. `ReturnType<…>` of the registry entry: an inferred one fails the declaration
  build with TS2742. In code whose inferred types develop already publishes, gate the type instead
  (read [Keeping types unchanged without strict mode](#keeping-types-unchanged-without-strict-mode)).

- A value from outside the type system: a request body, a database row (a morph `type` column,
  lifecycle `event.model.uid`), stored JSON, a callback typed as `string` in a package that
  `@strapi/types` depends on, or a value from a third-party type that is wrong for the installed
  version (name the version in the comment).
- A license-gated contract in code that runs only under the license, through a `NonNullable<…>`
  getter, as review workflows' `getService` does (read [Package authors](#package-authors)).
- A test double that implements only part of its type. Tests follow these rules too: cast the
  double to the type it stands for, never to `any`, and name what it implements. A partial object
  needs `unknown` first (TS2352):

  ```ts
  // Test double: only getModel and the locales service.
  global.strapi = {
    getModel,
    plugins: { i18n: { services: { locales } } },
  } as unknown as Core.Strapi;
  ```

A cast that develop already has stays as it is. When you tie that code to its contract, write
`satisfies` before the cast, as in `content-manager/server/src/history/controllers/index.ts`:
`} satisfies HistoryControllers as unknown as Plugin.LoadedPlugin['controllers'];`.

### Registered contracts without new `any`

`yarn test:types:contract-any` lists every `any` that an application with strict types reads in
the registered contracts, and fails when the list differs from
`tests/types/contract-any/known-any.json`. CI runs it as the last step of the `typescript` job.

The check builds an application program from the published declarations (`dist`, so build first)
once per license scope: every licensed feature listed, and no license marker. It walks each member
of every service and controller entry, each entry of the other `Strapi.Registries` interfaces, and
`Core.Strapi`, `Core.MiddlewareHandler`, `Core.ControllerHandler` and `Core.PolicyHandler`. The walk
follows members, call parameters and results, index signatures, and the items of arrays, promises,
maps and sets, 6 levels deep. `Core.Strapi` members and `ContainerEntries` entries are core API:
they are walked 3 levels deep. The walk does not enter TypeScript lib or third-party types, so a
third-party `any` is reported only where a Strapi type exposes it. An unresolved type in a
published declaration is reported as `<error>`.

The check resolves types from the repository's `node_modules`, so it cannot see an `any` that only
an application gets, from a type package that the repository installs as a development dependency.
With strict types, `strapi.server` no longer reads one: its router types are written in
`@strapi/types` (read [The server router](#the-server-router)).

It fails with one line per difference:

- `NEW`: an application reads `any` at that path. Type it. To keep the strict-off output
  unchanged, write the gate out in the declaration:
  `Core.IsStrict extends true ? <type> : <previous type>`. An inferred result that contains a gate
  is emitted as its strict-off side, `any`, so the check still fails.
- `GONE`: a listed path is no longer `any`. Drop it from the list.
- `NO REASON`: a listed member has no `reason`.

When an `any` must stay, or after a fix, build and run
`node tests/types/contract-any/check.cjs --update`. It keeps the reasons of the members still
found, drops the paths that are gone, and adds new members with an empty `reason`, so the check
fails until you write one. `tracking` is optional. `--print` lists what the check finds without
comparing.

At each rebase on develop, build and run `yarn test:types:contract-any`: a develop change can add
an `any` to a contract.

## Declaring a package's contracts

Keep contracts in the package that implements them, under `server/src/types/`, and declare them
in the `Package*` registries: `PackageServices`, `PackageControllers`, `PackagePolicies`,
`PackageMiddlewares`, and `PackageConfigs`. Content-type schemas go in
`PackageContentTypeSchemas`, described below. The type of the provider a plugin sets on itself goes
in `PackagePluginProviders` ([Plugin providers](#plugin-providers)). The `App*` registries belong
to applications.

```ts
// server/src/types/index.ts
declare global {
  namespace Strapi {
    namespace Registries {
      interface PackageServices {
        'plugin::i18n.locales': ServiceContracts.LocaleService;
      }
    }
  }
}
```

- Re-export the module from the server entry with `export type * from './types'`. The emitted
  `strapi-server` declaration must keep that re-export, because it is what `registries.ts` files,
  `@strapi/strapi/strict-types`, and generated application types load.
- Packages with an `exports` map also map `strapi-server` in `typesVersions`, for consumers
  that use the legacy `Node` module resolution.
- Do not augment `Strapi.Registries.Settings` in published source. Only `@strapi/types/strict`
  sets the switch. Type generation warns when a plugin's server declaration, or a declaration of
  the plugin that it imports or re-exports by a relative path (such as `export * from './types'`),
  imports `@strapi/strapi/strict-types` or augments `Strapi.Registries.Settings`. Such a plugin
  turns strict types on for every application that loads it. Only applications with strict types
  on are warned
  ([typescript-utils](../packages/utils/typescript/index.md)).
- Publish every declaration the server entry imports. Type generation warns when a relative import
  of the plugin's server declaration, or of a declaration of the plugin it imports, does not
  resolve, or resolves only to a JavaScript file (with `allowJs`): the warning names the plugin,
  each declaration and its missing imports. The contracts
  those modules declare are missing, so their lookups read as `unknown` in the application.
- Build a plugin that publishes contracts with `@strapi/sdk-plugin` 6.1.0 or later. 6.0.1 emits
  only the entry declaration (`dist/server/src/index.d.ts`), not the modules it imports, such as
  the one that declares the contracts. Consumers then read `unknown` from strict lookups, or `any`
  with `skipLibCheck: true`, and get TS2307 with `skipLibCheck: false`. The SDK `build` and
  `strapi-plugin verify` still pass: `verify` checks that export targets exist, not that
  declarations resolve. To check, pack the plugin and type-check a consumer with
  `skipLibCheck: false`, or check that `dist` has a `.d.ts` for each module the entry imports.
- Check implementations against their contracts with a type annotation or `satisfies`.
- Check the names of the runtime maps (`services`, `controllers`) against the registered names,
  given by `keyof Core.RegisteredFor<Strapi.Registries.PackageServices, 'plugin::x'>`. A plain
  object literal that `satisfies Record<RegisteredNames, unknown>` is checked both ways. Spread
  entries escape the excess property check: compare such maps with
  `Core.Assert<Core.SameNames<…>>`.
- `Core.ServiceFactory<uid>` checks a service factory against the contract registered for `uid`,
  and `Core.ControllerFactory<uid>` does the same for a controller factory. With strict types
  disabled, `Core.ControllerFactory` accepts a factory that returns any object, because
  `Core.Controller` rejects what `createCoreController` returns.
- A `createCoreController` or `createCoreService` config can return a value computed from `this`,
  such as `return this.transformResponse(await this.sanitizeOutput(articles, ctx))`: the factory
  keeps all its actions, and `satisfies Core.ControllerFactory<uid>` checks them. In a method whose
  returned value reads `this`, `this` does not carry the types of the other custom members. In a
  controller, they are typed through `Generic` (`Core.ControllerHandler`). In a service with strict
  types, a call to another custom method returns `unknown`. To return what another custom member
  returns through `this`, annotate the method's return type. The factories type `this` from a type
  parameter that TypeScript does not infer (`TThis`, see
  `Core.CoreAPI.Controller.FactoryConfig`). Do not pass it.
- With strict types, a `createCoreService` config whose UID has a registered contract (a
  `ServiceContract` export) must define the members the contract adds to the core service, and
  their unannotated parameters take the contract's types: `async total({ boxId, factor })` is
  checked against `total(input: { boxId: string; factor: number })`. A missing member, or a
  parameter type that does not accept the contract's, is an error at the config. In `this`, the
  contract's members keep their types, also in a method whose returned value reads `this`. Other
  members of the config keep the types of `Core.CoreAPI.Service.Extendable`: their unannotated
  parameters are `any`, and a call to them through `this` returns `unknown`.
- In an application, type generation registers the `ServiceContract` or `ControllerContract` type
  that a service or controller module exports. Check the module's factory against its own UID only
  with that export: without it, the registered type is inferred from the factory itself, so type
  generation lists the UID in `Strapi.Registries.InferredServices` or `InferredControllers`, and
  `Core.ServiceFactory` and `Core.ControllerFactory` reject it (TS2344).
- A `createCoreService` override without a `ServiceContract` export keeps the call signature of
  strict types off, by design (`Core.CoreAPI.Service.Extendable`). For example,
  `async create(params) { return super.create(params); }` makes `strapi.service(uid).create` accept
  `lookup` and any `data` key, and return `any`. The same applies to `update` and `createOrUpdate`.
  To get the checks and the typed result back, export
  `type ServiceContract = Core.CoreAPI.Service.ContentType<uid> & { … }` from the service module and
  add `satisfies Core.ServiceFactory<uid>` to the factory.
- A `createCoreService(uid)` without config, as `strapi generate` writes it, has no override: with
  strict types it is the strict core service of `uid` (`Core.CoreAPI.Service.ContentType<uid>`),
  with every check and the typed results. A config that adds no member (`{}`, `() => ({})`,
  `undefined`) is the same.
- With strict types, a `createCoreController(uid)` without config, or with a config that adds no
  action (`{}`, `() => ({})`), has the content-type actions only. A typed router
  (`Core.RouterInputFor`) then rejects any other action name, such as `'article.findd'`, which
  would fail at boot.
- Declare one contract per UID. Conflicting `Package*` declarations fail with TS2717, and
  `skipLibCheck` can hide the conflict in a consumer.
- A package bundled with `@strapi/strapi` that registers contracts must also be imported by
  `packages/core/strapi/strict-types.d.ts`.
- A service or controller that exists only under a license wraps its entry in `Core.Licensed` or
  `Core.LicensedExtension`. Read [License-gated contracts](#license-gated-contracts).

### Service contracts

A service contract is a `type` in `server/src/types/`. Write the members that applications and
other packages call by hand, with the JSDoc that explains the runtime behavior.

Write the contract as a standalone type with every member, e.g. `EmailService`
(`packages/core/email/server/src/types/services.ts`), and check every service and controller
against it with `satisfies Core.ServiceImplementation<uid>` or `Core.Implements<Contract>`, as
described in [Checking an implementation against its contract](#checking-an-implementation-against-its-contract).
A contract that reads its implementation (`ReturnType<typeof impl>`,
`Omit<ReturnType<typeof impl>, …> & {…}`, `Parameters<Impl['m']>`) cannot check it: the reference
is circular (TS7022). Some services still use that shape, e.g. `HistoryService`
(`packages/core/content-manager/server/src/types/services.ts`). Their implementation is not
checked, and their contract changes whenever the code does. Before you tie such a service, write
each member out as it resolves today, and prove with a temporary `Equal<New, Old>` assertion that
the resolved contract does not change.

Results that come from `strapi.db.query` are `any`, because the repository returns `Promise<any>`,
so the check passes whatever the contract says for them: runtime tests that read the rows back
pin those results until the repository is typed.

- Type such a result from the schema of its content type, with the `populate` and `select` of the
  call, as `strapi.documents(uid)` types its entries:
  `Modules.Documents.StrictResult<uid, params, 'published'>` gives every column, possibly `null`,
  and only the populated relations. Pick the selected columns from it, e.g. `regenerate` of
  `admin::api-token`. The admin services do so with strict types (`AdminRow` in
  `packages/core/admin/server/src/types/index.ts`), and so do the content-releases services
  (`ReleaseRow` and `ReleaseActionRow` in `packages/core/content-releases/server/src/types/index.ts`).
- When a row keeps a richer type than the schema gives, justify it in a comment next to the
  overlay. `ReleaseRow` keeps `name` a `string`: the create and update validation requires it
  (`packages/core/content-releases/server/src/controllers/validation/release.ts`), but a direct
  service call skips that check, so the comment states the assumption. `ReleaseActionRow` keeps the
  domain types of `contentType`, `entryDocumentId` and `reason`, and the entry of a `findPage` row
  has a `locale` of `string | null`, because the runtime returns `null` for a content type without
  i18n. The other fields of that entry are values, `unknown` as in `AnyDocument`.
- Check the rows against the types with a shape comparison, in
  `tests/api/tests/strict-types/`: the probe module `admin-service-shapes/probe.ts` makes the
  calls in the server (a server script built by `utils/probe-script.ts`), and the API test compares
  the shape of each runtime result with the type of its variable in a strict program
  (`utils/shapes.ts`). The content-releases services do the same in
  `content-releases-service-shapes.api-test.ts` with its `content-releases-service-shapes/probe.ts`.
- Keep the members that the package itself calls on the implementation's types: internal code reads
  them through its own `getService` (`ImplementationServices` in the admin).

Leave a member unchecked, and keep the rest of the service tied, when the tie cannot express it
without a cast:

- A generic contract member, e.g. `formatDocumentWithMetadata<TDocument>`, fails against a
  non-generic implementation (TS1360).
- A service built with `Object.assign` after its declaration, e.g. the permission checker, never
  carries the assigned members in its inferred type.
- A member whose implementation disagrees with its contract and whose fix would change the types
  without strict mode stays untied until the fix lands on develop.

Contracts type every member of a registered service, including members that only the package
itself calls. Tag those members `@internal` in their JSDoc, as well as controller actions that no
route references. The tag is documentation only: no build
sets `stripInternal`, so the declarations keep the members and strict callers still see their
types. Other packages and applications must not rely on them.

### Checking an implementation against its contract

`Core.Implements<Contract>` and `Core.ServiceImplementation<uid>` tie the code to its contract.
With strict types, they are the contract: unannotated parameters take the contract's types, and
missing members, parameters and results are errors at the implementation. Without strict types,
they keep the member names with `any` parameters and results, so the published declarations keep
the implementation's own types.

Use them after `satisfies` only. An annotation (`const x: Core.Implements<C>`) publishes the type
itself instead of the implementation's.

| Implementation                         | Write                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Service factory returning an object    | `export default (({ strapi }: { strapi: Core.Strapi }) => ({ … })) satisfies Core.ServiceImplementation<'plugin::x.y'>;` |
| Exported function                      | `export const f = ((a, b) => { … }) satisfies Core.Implements<XService['f']>;`                                           |
| Object returned with shorthand members | `return { a, b } satisfies Core.Implements<XService>;` checks the members, not their parameters                          |
| Controller object                      | `export default { … } satisfies Core.Implements<XController>;`                                                           |

`Core.ServiceImplementation` reads `Strapi.Registries.PackageServices`. A `Core.Licensed` entry is
checked against the contract it wraps.

- Remove a parameter annotation only when it is exactly `any`. Keep every other annotation as
  written: an unannotated `({ strapi })` would print the inferred import path instead of
  `Core.Strapi`.
- Write the type of a defaulted parameter (`count: number = 0`). Without strict types, the
  contextual `any` replaces the type the initializer gave it.
- An unannotated parameter is required even when the contract's is optional: write `(a, b?)` to
  keep it optional.
- A factory's returned object is not checked for members its contract lacks. An object literal
  that `satisfies` the contract directly is.
- A contract that reads its implementation (`Omit<ReturnType<typeof impl>, …>`,
  `Parameters<Impl['m']>`) cannot check that implementation: the reference is circular (TS7022).
  Write the contract as a standalone type first.
- A non-bare `any` (`{ data: any }`, `Record<string, any>`, `any[]`, an explicit `any` result)
  widens to `any` when dropped. Gate it instead, with the legacy side copied from the line it
  replaces and the strict side taken from the contract:

  ```ts
  create(opts: Core.IsStrict extends true ? Parameters<WorkflowsService['create']>[0] : { data: any })
  ```

### Controller contracts and typed routes

A package registers every controller it ships in `PackageControllers`. The contracts sit in
`server/src/types/controllers.ts`, next to a `Controllers` map keyed like the runtime controllers
map:

```ts
// packages/core/email/server/src/types/controllers.ts
export type EmailController = {
  send: Core.ControllerHandler;
  test: Core.ControllerHandler;
  getSettings: Core.ControllerHandler;
  verify: Core.ControllerHandler;
};

export type Controllers = {
  email: EmailController;
};

declare global {
  namespace Strapi {
    namespace Registries {
      interface PackageControllers {
        'plugin::email.email': Controllers['email'];
      }
    }
  }
}
```

- Tie each controller object to its contract, as for services:
  `export default { … } satisfies Core.Implements<XController>;`. When develop publishes the object
  through an annotation, keep it and add the check to the literal:
  `const controller: Core.Controller = { … } satisfies Core.Implements<LocalesController>;`. The
  published type stays, and an action missing from the contract or from the object fails. A map
  that `satisfies Record<RegisteredNames, unknown>`, as i18n's does, checks controller names only.
- Check the runtime map with `satisfies Controllers`. A missing action fails with TS2741. An
  action the implementation has outside the contract is not reported, because the map's values
  are imported objects, not literals. Compare the action names of each controller with
  `Core.Assert<Core.SameNames<…>>` in a compile-only test to catch it, e.g. admin's
  `server/src/types/__tests__/controller-contracts.vitest.test.ts`.
- A controller factory (`({ strapi }) => ({ … })`) is checked in its own module with
  `satisfies Core.ControllerFactory<uid>`. The map check leaves it out, e.g.
  `satisfies Omit<Controllers, 'schema'> & { schema: unknown }`.
- A controller whose action names are built at runtime is left out of the map check the same way.
  Check its sources instead. Admin's `transfer` controller prefixes the actions of `runner.ts` and
  `token.ts` with `mapKeys` (`runner-push`, `token-list`, …), so each source
  `satisfies PrefixedActions<Controllers['transfer'], 'runner'>`, a mapped type that strips the
  prefix from the contract's names. Typing the built map instead would change its published type.
- Check routes against the map: `satisfies Core.RouterInputFor<Controllers, 'plugin::email'>` for a
  router, `satisfies Core.RouteInputFor<Controllers, 'plugin::documentation'>[]` for an array of
  routes. A string handler must name an action of a contract, and policies and middlewares are
  checked as described in [Policy and middleware contracts](#policy-and-middleware-contracts).
  The router's `type` follows the namespace, with and without strict types, as Strapi sets it
  when it registers the router (`register-routes.ts`): an API router (`'api::<name>'`) takes no
  `type`, because Strapi always registers it as `content-api`; a plugin router (`'plugin::<name>'`)
  is `admin` unless it declares `type: 'content-api'`; without a namespace, `type` is optional.
- Keep the published route type. `satisfies` on an unannotated literal keeps its literal types,
  which changes the emitted declaration. Annotate the variable with the widened type that develop
  infers, then add `satisfies`.
- Check routes against the hand-written `Controllers` map, not against the registry. A
  `Core.Licensed` entry is `Contract | undefined` in a package program, with no actions to
  reference.
- Routes mounted only with controllers merged over another map check against both maps. Admin's
  EE routes use `RouteControllers` (`ee/server/src/types/controllers.ts`), the CE `Controllers`
  intersected with the EE ones: in the package program, the registered
  `Core.LicensedExtension` entries make the EE-only actions optional.
- A helper that builds routes widens its literals before the route array is checked. Type its
  handler parameter as `Core.ControllerActionReference<Controllers>`, and add
  `satisfies Core.RouteConfigFor` to the `config` it returns so that policy names stay literal, as
  `authenticatedAdminRoute` in admin's `routes/users.ts` does. A helper that takes permission action
  IDs types them as `Core.PermissionActionReference[]`, as `getRouteConfig` in admin's EE
  `audit-logs/routes/audit-logs.ts` does.
- A route that names a policy or middleware of a package this package cannot load is checked
  against a local type that leaves those names unchecked, with a comment naming the reason. Admin's
  forgot-password route uses `plugin::email.rateLimit`, and email peer-depends on admin, so
  importing email's contracts would be a cycle. `ForgotPasswordRoute` in
  `routes/authentication.ts` keeps `middlewares` as `string[]` for that handler only. Applications
  load both packages and check the name.

### Config contracts

A config namespace has two types:

- The input type is what applications write in `config/*.ts`, e.g. `Core.Config.Server`. It lives
  in `@strapi/types`.
- The resolved contract is what `strapi.config.get` returns once the loader has merged defaults.
  It lives in the package that loads the config and applies the defaults, under a `ResolvedConfig`
  namespace named like the input type, e.g. `ResolvedConfig.Server`, and is the type registered in
  `PackageConfigs`. A field the loader always defines is required, even when it is optional in the
  input type. A field that the defaults do not set stays optional: upload's `providerOptions` is
  absent unless the application sets it.

The JSDoc of each type links to the other. `@strapi/core` keeps one file per core namespace in
`packages/core/core/src/types/config/` and registers them in `packages/core/core/src/types/index.ts`.

With strict types, `strapi.api(name).config(key)` reads the contract registered under `api::<name>`,
as `strapi.plugin(name).config(key)` reads `plugin::<name>`; without one it returns `unknown`.

The values an application writes in `config/plugins.ts` are not checked against these contracts:
`Core.Config.Plugin` types each plugin's `config` as `unknown`, so `{ sizeLimit: 'big' }` compiles
for upload. With strict types, the reads are typed from the registered contract:
`strapi.plugin('upload').config('sizeLimit')` and `strapi.config.get('plugin::upload.sizeLimit')`
are a `number`. To check an entry, write `satisfies Partial<…>` with the plugin's own config type,
when it exports one:

```ts
// config/plugins.ts
import type { Core } from '@strapi/strapi';
import type { UploadConfig } from '@strapi/upload/strapi-server';

const config = (): Core.Config.Plugin => ({
  upload: { config: { sizeLimit: 250 * 1024 * 1024 } satisfies Partial<UploadConfig> },
});

export default config;
```

The registered type is the config merged with the plugin's defaults, so a plain `satisfies` also
requires the keys that the defaults set, e.g. `enabled` and `provider`.

With strict types, a direct read such as `strapi.config.server` is `unknown`. These properties are a
copy of the config taken when the container is created, which a later `set` leaves stale. Read
config with `strapi.config.get('server.url')`.

With strict types, `strapi.config.get` rejects a path inside a registered namespace that names a key
the contract cannot have: `strapi.config.get('server.hostt')` is an error that lists the keys of
`server`. Below a value the contract leaves open (an index signature, `unknown`, an array, or a
union with a primitive), any key is accepted and the value is `unknown`. Paths of unregistered
namespaces, dynamic paths and calls with an explicit type argument keep the permissive signature.
`strapi.plugin(name).config(key)` and `strapi.api(name).config(key)` still return `unknown` for a key
outside the contract.

### Policy and middleware contracts

`PackagePolicies` and `PackageMiddlewares` map a full UID to the config the policy or middleware
accepts: the second parameter of a policy handler, the first parameter of a middleware factory,
`undefined` when there is none. With strict types, route configs (`Core.RouterInputFor`,
`Core.RouteConfigFor`, `Core.RouterInput`, `Core.RouteConfig`) treat each registry as a complete
inventory: once any entry is registered, they reject unregistered
names. A package that registers policies or middlewares registers all of them.

With strict types, `factories.createCoreRouter(uid, { config })` checks the config of each core
route as `Core.RouteConfigFor` does. Relative policy names resolve in the router's API or plugin,
e.g. `api::article` for `api::article.article`. It rejects the names of a plugin without contracts,
such as a local plugin in `src/plugins`, until the plugin or the application declares them: read
[Plugins without contracts](#plugins-without-contracts). Without strict types, the core router
config keeps its unchecked type, and `Core.RouteConfigFor` takes the form that config accepts, so a
`Core.RouteConfigFor` constant can be passed to it: `auth.scope` is required, a `{ name, config }`
policy or middleware takes an object config, and a middleware has no `{ resolve, config }` form.
Policy and middleware names are not checked.

- A route references a policy or middleware by name alone only when its config is optional. Runtime
  passes `{}` when the config is omitted, so a config whose fields are all optional counts as
  optional. This holds with and without `strictNullChecks`. Without it, a config that also accepts
  `undefined`, such as `{ header: string } | undefined`, is required: the program cannot tell it
  apart from `{ header: string }`. The `@strapi/typescript-utils/tsconfigs/server` preset and the
  application templates before [#26779](https://github.com/strapi/strapi/pull/26779) compile
  without it.
- `{ name, config }` checks `config` against the registered contract. Inline handlers and
  `{ resolve, config }` entries are not checked.
- With strict types, `Core.RouteConfig`, and so `Core.RouteInput` and `Core.RouterInput`, checks
  its references as `Core.RouteConfigFor` does: a router does not have to be typed
  `Core.RouterInputFor` to be checked. A middleware takes the `{ name, config }` and
  `{ resolve, config }` forms, and a loaded route (`Core.Route`) holds them too. Its router does not
  name its namespace, so a relative policy name is accepted when it is relative to any API or
  plugin. Without strict types, `Core.RouteConfig` keeps develop's type: any policy name, and a
  middleware name or an inline handler.
- `auth.strategies` accepts strategy names and strategy objects, as the runtime does (admin's
  transfer routes pass the data-transfer strategy). `Core.RouteConfig` keeps names only.
- With strict types, a policy handler returns a boolean or nothing, or a promise of one: the server
  awaits it. `strapi.auth.verify` resolves to `unknown`: what it resolves to depends on the
  strategy. In both modes, an auth strategy's `verify` may return without a promise
  (`Modules.Auth.Strategy`), as the admin token strategies do: the auth service awaits it.
- In `config/middlewares.ts` (`Core.Config.Middlewares`), an entry that names a registered
  middleware is checked against its contract, as a route reference is: unknown keys and wrong value
  types are rejected, the name alone is accepted only when the config is optional, and a function
  `origin` of `strapi::cors` receives the Koa context. Each `strapi::*` middleware defaults its
  config, so the create-strapi-app list compiles as names alone. Type generation registers the
  application middlewares (`global::*`, `api::*`). Two forms stay open: `plugin::*` names, for
  third-party plugins that register no contract, and `{ resolve, config }` entries, for npm packages
  and paths. Other unregistered names, which the runtime cannot resolve, and handler functions are
  rejected. A registered `plugin::*` name with a config outside its contract also matches the open
  `plugin::*` form, and compiles. The file is checked only where its export is typed, e.g.
  `export default [...] satisfies Core.Config.Middlewares` or
  `const config: Core.Config.Middlewares = [...]`, as in the create-strapi-app templates; a function
  export annotates its return type.
- `strapi.middleware(name)` resolves a registered name to `MiddlewareFactory<Config>`, and an
  unregistered or dynamic name to `unknown`. Code that resolves dynamic names passes the factory type
  explicitly: `strapi.middleware<Core.MiddlewareFactory>(name)`.
- `@strapi/core` registers the `strapi::*` middlewares in `packages/core/core/src/types/index.ts`.
  Type generation registers application middlewares (`global::*`, `api::*`) in `AppMiddlewares`
  (`types/generated/middlewares.ts`).

### Permission action contracts

`Strapi.Registries.PermissionActions` lists the admin permission action IDs. A key is the ID the
admin action provider computes from the `uid` and `pluginName` of a registered action
(`computeActionId`): `api::<uid>` without a plugin name, `admin::<uid>` for `'admin'`, and
`plugin::<pluginName>.<uid>` otherwise. Values are not read: declare each ID as `true`.

Actions are registered at boot, by phase:

- Admin and the bundled packages register theirs in `bootstrap`. Content releases registers in
  `register`.
- An application registers in the `register` or `bootstrap` of `src/index.ts`. The `bootstrap`
  phase is allowed since [#28327](https://github.com/strapi/strapi/pull/28327).
- A plugin registers in its own `register` or `bootstrap`, usually `bootstrap`.

Type generation never runs `bootstrap`: `strapi ts:generate-types` runs `register` only, and no
generator writes permission action IDs. Every ID is typed by a declaration from the package, plugin
or application that registers it, never generated.

An application declares its IDs, and those of its local plugins, in one line from the `as const`
list it passes to `registerMany`. `Core.PermissionActionsOf` computes one `true` entry per ID, so
the declaration cannot drift from the registration:

```ts
// src/index.ts
import type { Core } from '@strapi/strapi';

export const actions = [
  { section: 'settings', category: 'reports', displayName: 'Export reports', uid: 'report.export' },
  { section: 'plugins', displayName: 'Read items', uid: 'items.read', pluginName: 'my-plugin' },
] as const;

declare global {
  namespace Strapi.Registries {
    // An interface merges into the registry: a type alias cannot.
    // eslint-disable-next-line @typescript-eslint/no-empty-interface
    interface PermissionActions extends Core.PermissionActionsOf<typeof actions> {}
  }
}
```

- The list must be `as const`. Without it, each `uid` is a `string`, and the declaration opens the
  whole `api::` namespace: every `api::*` ID is accepted.
- The admin validates each registration at boot
  (`packages/core/admin/server/src/validation/action-provider.ts`), and Strapi does not start when
  one fails: a `plugins` action needs a `pluginName`, a `settings` action a `category`, and a
  `contentTypes` action `subjects`. An application's own action, with an `api::` ID, is a
  `settings` action.
- With strict types, `register` and `registerMany` take the input type of that validation schema,
  one member per section, so a `plugins` action without `pluginName` fails to compile. Write the
  actions inline or as an `as const` list: a list without `as const` widens `section` to `string`,
  which matches no section, and fails to compile. They also check the computed ID of each action
  from its literal fields. A key the action's section does not have fails to compile, as the
  strict validation schema rejects it at boot. The check reads each member of a union type on its
  own: an action typed with an explicit union, e.g. the result of a function annotated
  `SettingsAction | PluginsAction`, fails to compile when one member has such a key.
- With strict types, the action provider hooks (`willRegister`, `didRegister`, `willDelete`,
  `didDelete` and `appliesPropertyToSubject`), the section handlers and matchers receive the
  action as the provider stores it (`StoredAction`), one member per section, and `get` and `values`
  return it. Check `section` before reading `category`, `subjects`, `pluginName` or
  `subCategory`: `category` needs `section === 'settings'`. `getAllowedActionsForRole` of the
  `admin::action` service returns the same type, and `getPermissionsWithNestedFields` of the
  `admin::content-type` service accepts the actions `values()` and `get` return.
- The declaration must be an `interface` to merge into the registry. The repository ESLint config
  flags an empty interface (`@typescript-eslint/no-empty-interface`), hence the disable comment.
- The application program excludes `src/plugins/**`, so the application declares the IDs of its
  local plugins that its typed configs name, as above with `pluginName`.
- A plugin author declares the same way from the plugin's own list, in its server source.

A package in the monorepo lists its IDs explicitly, next to its other registry declarations:

```ts
// packages/core/content-type-builder/server/src/types/index.ts
declare global {
  namespace Strapi {
    namespace Registries {
      /** Registered at bootstrap (`bootstrap.ts`). */
      interface PermissionActions {
        'plugin::content-type-builder.read': true;
      }
    }
  }
}
```

- It is additive, with no `Package*` and `App*` pair. Keys are runtime IDs, not ownership: two
  declarations of an ID describe the same action, so they never conflict. The package that
  registers an action declares its ID, in the file that holds its other registry declarations.
  Applications declare the actions they register.
- Check that the declared IDs equal the registered ones. Write the action list `as const` and
  compare its computed IDs with the declared IDs of the package's namespace:

  ```ts
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  type ActionIds = Core.Assert<
    Core.SameNames<
      Core.PermissionActionId<(typeof actions)[number]>,
      Extract<Core.RegisteredPermissionAction, `plugin::content-type-builder.${string}`>
    >
  >;
  ```

  The check is compile-only and fails in both modes, with `{ unregistered, unimplemented }`
  naming the IDs on each side. Filter on the prefix of the IDs the list registers: review
  workflows registers `admin::review-workflows.*`, so admin's own check excludes that prefix.
  A package with several lists compares their union: admin's check covers its CE list and its EE
  lists (`ee/server/src/config/admin-actions.ts`).

  `as const` changes the declaration of a list that is already published. Keep its type without
  strict types: write `satisfies Core.IsStrict extends true ? … : unknown` instead of `as const`,
  and gate the check on `Core.IsStrict` too, as
  `packages/core/content-releases/server/src/constants.ts` does.

- Pass the list straight to `registerMany`. With strict types, `register` and
  `registerMany` check the computed ID of each action (`Core.PermissionActionCheck`). An
  unregistered ID fails on the `uid`, with a message that names it, e.g.
  `'Unregistered permission action: plugin::i18n.locale.raed'`. Only literal IDs are checked: an
  action with a wide `uid: string` passes the ID check.
- Action provider reads (`get`, `has`, `appliesToProperty`, `unstable_aliases`) accept any runtime
  ID, such as `string` or a template literal, and reject an unregistered literal with TS2345.
- The `actions` of `admin::hasPermissions` (in its string, tuple and object forms) and of
  `plugin::content-manager.hasPermissions` take `Core.PermissionActionReference`. With strict
  types, once any ID is declared, they accept declared IDs only, and a typo fails with TS2820
  "Did you mean". Without any declared ID they accept any string, unlike policies, where an empty
  inventory accepts no name. An application always loads admin's declared IDs, so in a strict
  application the inventory is always closed: an ID that no package, plugin or application declares
  fails to compile. The application `tsconfig.json` sets `noEmitOnError`, so it also fails
  `strapi build`.
- A package program sees the IDs of the packages it loads (`registries.ts`), as for the other
  registries. Applications load every bundled package.
- Name action IDs in route configs as literals. A constant read from an object without `as const`
  is a `string` and fails the check. Adding `as const` to a published constant changes its
  declaration, so prefer the literal, or cast the constant to its literal, as upload's
  `routes/view-configuration.ts` does.
- The IDs of content releases (`cms-content-releases`) and review workflows (`review-workflows`)
  exist only when their EE feature is enabled. Their packages declare them with a JSDoc line that
  names the feature. A route that names one works on every license: without the feature, the
  policy denies, as for any permission the user lacks. Admin declares its EE IDs the same way:
  `admin::provider-login.*` (`sso`) and `admin::audit-logs.*` (`audit-logs`).
- Users-permissions is JavaScript and declares no ID. An application that names its actions
  (`plugin::users-permissions.*`) in a typed config declares them in `PermissionActions`.
- Register actions in the `register` or `bootstrap` of a plugin or an application. Once every
  `bootstrap` has run, admin removes the stored permissions of every unregistered action, in its
  `strapi::app.afterBootstrap` handler; registering an action after that throws. The second
  registration of an ID throws at boot, and the second registrant may be the owner.
- Without strict types, `Core.PermissionActionReference` is any string, with the declared IDs
  listed for completion, and the action provider keeps develop's signatures.

### Hook contracts

`Strapi.Registries.Hooks` maps a hook UID to the hook's contract: its kind and the context its
handlers receive, e.g. `Core.AsyncParallelHook<Core.ContentTypesSyncContext>`. It is additive, with
no `Package*` and `App*` pair: any code can replace a hook at runtime (`set` overwrites it, `extend`
wraps it), but the package that calls the hook builds the context, so nobody else can change it.

- The package that sets and calls a hook registers it. Applications register their own hooks in the
  same registry; type generation does not, because hooks are set in code, not loaded from files.
- With strict types, `strapi.hook(uid)` and `strapi.hooks[uid]` resolve a registered UID to its
  contract, and any other UID to `unknown`. `strapi.get('hooks')` resolves to
  `Core.StrictHooksRegistry`, its entry in the container registry
  ([Container contracts](#container-contracts)): `set`, `add` and `extend` accept only a hook of the
  registered contract for a registered UID, and any hook otherwise.
- `@strapi/types` registers the `strapi::content-types.beforeSync` and `afterSync` hooks of the
  Strapi instance in `packages/core/types/src/core/hook.ts`, so packages that depend only on
  `@strapi/types` see them.

### Core store contracts

`Strapi.Registries.Stores` maps a core store row to the JSON shape of its value. It is keyed by the
storage key the runtime builds from the params of `strapi.store`: `<type>_<name>_<key>`, or
`<type>_<key>` without a name (`packages/core/core/src/services/core-store.ts`). For example,
`{ type: 'plugin', name: 'i18n', key: 'default_locale' }` reads `plugin_i18n_default_locale`. Keys
built at runtime register a template-literal key, e.g.
``[key: `core_admin_homepage-layout:${string}`]``.

- The value is the shape the owner writes, as JSON: a `Date` is read back as a string and
  `undefined` properties are dropped. Declare it explicitly rather than reusing a type that holds
  runtime-only values.
- It is additive, with no `Package*` and `App*` pair. A row is shared data: any code can write it,
  and its owner keeps reading it with its own contract. The package that writes and reads a key
  registers it, in the same `declare global` block as its other contracts. Applications register
  their own keys.
- With strict types, `strapi.store` resolves to `Modules.CoreStore.StrictCoreStore`: a read of a
  registered key resolves to its value or `null` (no row), and a write takes its whole value. The
  type mirrors the runtime defaults: `get` reads `'core'` rows when the params have no type, `set`
  and `delete` do not. Unregistered keys, and wide keys such as `key: string`, keep `unknown`.
- A `type` or `name` that is a union, optional, or may be `undefined` addresses every row it can
  build, the default row included when it may be missing: a read resolves to the union of their
  values (`unknown` if one is unregistered), and a write takes a value that fits every registered
  one, since it may land on any of them.

### Event contracts

`Strapi.Registries.Events` maps an event name to the tuple of arguments an emit passes after the
name. Nothing defines an event at runtime and several producers can share a name, so the tuple is
the union of every producer's payload, e.g. `'user.delete': [{ user } | { users }]`.

- It is additive, with no `Package*` and `App*` pair. The package that emits a name registers it,
  with the payload of each of its producers. Applications register the events they emit.
- With strict types, `strapi.eventHub` resolves to `Modules.EventHub.StrictEventHub`: an emit of a
  registered name must pass one of its payloads, and `on`, `once` and `addListener` listeners
  receive them. Unregistered names, and wide names such as `string`, keep their types.
- Subscribers (`subscribe`, `unsubscribe`) receive every event, registered or not, so with strict
  types their arguments are `unknown`. A subscriber checks the event name and narrows the payload at
  runtime. Without strict types, they stay `any`.
- The `entry` of the `entry.*` payloads is `Modules.Documents.AnyDocument`
  (`packages/core/core/src/types/index.ts`). With strict types, listeners read its values as
  `unknown`: read [Document results](#document-results).
- An emit is only checked when its name is a literal. A helper that takes `event: string` passes
  any payload.
- Events emitted through `emitAudit` (`@strapi/utils`) are not registered: it takes any payload, so
  nothing would check their producers.

### Container contracts

`Strapi.Registries.ContainerEntries` maps a container name to the value `strapi.get(name)` returns:
the value given to `strapi.add(name, resolver)`, or what its factory returns. The container calls a
function resolver once, with the container and the `args` of the first `get`, and caches the
result.

```ts
// server/src/types/index.ts
declare global {
  namespace Strapi {
    namespace Registries {
      interface ContainerEntries {
        'plugin-x.greeter': GreeterService;
      }
    }
  }
}
```

- It is additive, with no `Package*` and `App*` pair. A second `add` of a name throws and the
  container has no `set` or `extend`, so nobody can replace a value another package added. The
  package that adds a name registers it, in the same `declare global` block as its other contracts.
  Applications and plugins register the names they add.
- With strict types, `strapi.get(name)` resolves a registered name to its value, and any other name,
  or a name known only at runtime, to `unknown`. An explicit type argument wins, also over a
  registered name: `strapi.get<MyValue>('plugin-x.thing')`. It is never inferred from the
  expected type, so `const x: Foo = strapi.get('plugin-x.thing')` fails instead of compiling as an
  unchecked cast.
- `strapi.add(name, resolver)` lists registered names for completion and checks the resolver of a
  registered name against its value: a factory that returns the value, whose `container` parameter
  is the strict `Strapi`, or the value itself. A function value is rejected, because the container
  would call it as a factory: wrap it, `strapi.add('plugin-x.format', () => format)`. An
  unregistered name, or a name known only at runtime, takes any resolver. `add` returns the strict
  container, so a chain keeps resolving registered names.
- `coreStore`, `hooks` and `db` register a strict view, which refines the implementation with a
  registry the implementation cannot check: store rows read from the database, hooks any plugin
  can replace, and lifecycle events of whatever query runs. `add` checks these names against the
  implementation's contract (`Modules.CoreStore.CoreStore`, the untyped hooks registry,
  `Database`), and `get` returns the strict view. This closed list (`StrictContainerOverlays` in
  `packages/core/types/src/core/container.ts`) is a trust boundary: only `@strapi/core` adds a
  name with a strict view, and a second `add` of a name throws, so other packages do not need one.
- `@strapi/types` registers the names `@strapi/core` adds, and `ai.admin` and
  `audit-logs-lifecycle`, which `@strapi/admin` adds and other packages read
  (`packages/core/types/src/core/container.ts`). A name a `strapi.*` getter reads has the getter's
  type, the strict view included: `server`, `eventHub`, `coreStore`, `hooks`, `db` and `admin`. The
  core registries, such as `content-types`, `services` and `modules`, are registered as `@internal`:
  read them through their getters. `@strapi/admin` registers its EE `audit-logs` service in its own types.
- A name added only under a license or a config, such as `audit-logs-lifecycle`, is registered with
  its value, not `| undefined`: `get` throws when the name was not added. Check `strapi.has(name)`
  first.
- Without strict types, `get` returns its type argument, `any` by default, and `add` takes any
  resolver, as before.

### Content-type schemas

A package declares the schemas of its own content types by hand, in
`server/src/types/content-types.ts`, as type generation writes them for an application that does
not extend them. Use one interface per content type, extending `Struct.CollectionTypeSchema` or
`Struct.SingleTypeSchema`, and register it in `PackageContentTypeSchemas`:

```ts
// server/src/types/content-types.ts
export interface FileSchema extends Struct.CollectionTypeSchema {
  collectionName: 'files';
  // info, options, pluginOptions as in `content-types/file.ts`
  attributes: Struct.WithSystemAttributes<
    'plugin::upload.file',
    {
      name: Schema.Attribute.String & Schema.Attribute.Required;
      // ...
    }
  >;
}

declare global {
  namespace Strapi {
    namespace Registries {
      interface PackageContentTypeSchemas {
        'plugin::upload.file': FileSchema;
      }
    }
  }
}
```

- Re-export the module from the server entry, as for the other contracts. Upload is the worked
  example: `packages/core/upload/server/src/types/content-types.ts`.
- `Struct.WithSystemAttributes<TUID, TAttributes>` adds the attributes Strapi adds to every content
  type (`createdAt`, `updatedAt`, `publishedAt`, `createdBy`, `updatedBy`, `locale`,
  `localizations`). An own attribute replaces the system attribute of the same name, e.g. `locale`
  on a localized content type.
- Never declare `AppContentTypeSchemas` in a package: only type generation writes it, and
  `yarn test:types:registries` fails when a bundled package's declarations augment it. Packages
  declare no component schemas, because they cannot ship components.
- Type generation writes every runtime UID, package ones included, to `AppContentTypeSchemas`. Its
  entry wins over the package entry for the same UID, because it carries what the application
  changed at runtime (extensions in `src/extensions`, attributes added by other plugins). Without
  generated schemas, as in a package compiled alone, the declared UIDs are precise and every other
  UID stays generic.
- A declared UID that type generation did not write stays in the application's content-type
  union, with the package schema. This bridges generated types that are stale after an upgrade,
  but it also accepts a UID that the runtime never registered, and a call on it throws. Declare
  only the content types the package registers whenever it is enabled, in every edition and under
  every license. `examples/strict-types/checks/package-schemas.ts` enforces it: a declared UID
  that the Community Edition example does not generate is a drift.
- Models added with `strapi.get('models').add`, such as the content history
  `plugin::content-manager.history-version`, are not content types. Type generation does not write
  them: never declare them in `PackageContentTypeSchemas`.
- An attribute a package adds to other content types only when the boot license lists a feature,
  such as the review workflows `strapi_stage` and `strapi_assignee`, is declared in
  `Strapi.Registries.LicensedContentTypeAttributes`, keyed by its gate: `attributes`, and the
  `except` schema shapes of the content types the package leaves out. Type generation with strict
  types leaves these attributes out (`LICENSED_ATTRIBUTES` in
  `packages/utils/typescript/src/generators/content-types/index.ts`, which a new attribute joins),
  and strict types add them to the schemas of an application that lists the gate in
  `typescript.licensedFeatures`. Review workflows is the worked example:
  `packages/core/review-workflows/server/src/types/content-types.ts`. Read
  [License-gated contracts](#license-gated-contracts).
- In strict mode, each declared UID is a required key of `strapi.contentTypes`, as generated UIDs
  are in an application. A plain record such as `Record<UID.ContentType, any>` no longer fits
  `Core.Strapi['contentTypes']`, so type a content-type record parameter as
  `Partial<Core.Strapi['contentTypes']>`. Code that maps over `strapi.contentTypes` and infers the
  result can exceed the type size TypeScript serializes (TS7056): annotate the source as
  `Internal.Registry.GenericContentTypeSchemas`, as `getSchema` in the content-type builder does.
- `examples/strict-types/checks/package-schemas.ts` compares each declaration with the generated
  schema, so a declaration that drifts from the runtime schema fails `yarn test:types:example`. It
  checks the packages installed in that application: those bundled with `@strapi/strapi` load
  through `@strapi/strapi/strict-types`, and another plugin needs to be added to the dependencies
  of `examples/strict-types`, whose type generation then imports its `strapi-server` declarations.

### Document results

With strict types and generated schemas, Document Service and core service results use
`Modules.Documents.StrictResult` (`packages/core/types/src/modules/documents/result/index.ts`). It
types what the runtime returns, not what the schema asks for:

- `id`, `documentId` and every selected scalar are present (no `?`). A scalar may be `null`, also
  when the attribute is `Required`.
- `publishedAt` follows draft and publish and the status of the call. Document Service reads default
  to drafts and core service reads to published entries. `locale` is a string on localized content
  types.
- `datetime`, `date`, `time` and `timestamp` results are strings. Inputs still accept `Date`.
- Populated to-many attributes are arrays, never `null`. Unpopulated attributes are absent.
- With the object notation, a key set to `false` is not populated and is absent: the runtime drops
  it. A key set to a dynamic `boolean` is optional, as is a key that only some members of a union of
  populate objects populate. A relation populated with `{ count: true }` is `{ count: number }`, for
  to-one relations too. Media and `morphOne` or `morphMany` relations ignore `count` and hold their
  usual value. Nested `fields` and `populate` do not change the populated value yet: it is the
  target's document with every attribute.
- A populated media is the `plugin::upload.file` document, as a populated relation is its target's
  document: `Schema.Attribute.MediaValue` reads the file schema with strict types, and stays `any`
  (`any[]` for multiple media) without them. A media attribute whose plurality is unknown stays
  `any`. The file schema declares `formats` as a JSON attribute, so with strict types a populated
  media gives it its own type: `Record<string, Schema.Attribute.MediaFormat> | null`, as in
  `article.cover.formats?.thumbnail.url`. In a `MediaFormat`, `sizeInBytes` is optional (formats
  stored before Strapi 4.20.5 have none) and so is `isUrlSigned` (set on read when the upload
  provider is private). The upload plugin types its stored formats with the same type (`FileFormat`
  in `packages/core/upload/server/src/types/services.ts`). A file document read on its own, such as
  `strapi.documents('plugin::upload.file').findOne()`, keeps `formats` as a JSON value. The `image`
  of a blocks image node is not a media value: it holds a copy of some file
  fields, taken when the image was inserted, with no `id` nor `documentId`. With strict types it has
  the fields the entity validator checks on an image node (`imageNodeValidator` in
  `packages/core/core/src/services/entity-validator/blocks-validator.ts`). Writes that skip the
  entity validator, such as `strapi.db.query`, can store other shapes. Without strict types it stays
  `any`.
- Params whose type has a string index signature, such as `ctx.query` and the result of
  `sanitizeQuery()`, are only known at runtime: the client sets `fields`, `populate` and `status`.
  Passed as is to `findMany` or `findFirst` of the Document Service, or to `find` or `findOne` of a
  core service, they give `Modules.Documents.StrictOpenResult`: `id` and `documentId`, every other
  attribute optional, populatable ones included, and `publishedAt` of either status. Two forms do
  not get it. A spread with other keys, such as `findOne({ ...ctx.query, documentId })`, drops the
  index signature, and its result follows the literal keys. `any` params keep the result of the
  method's constraint, so that `ReturnType` of a method stays typed.

Strict types also accept readonly arrays (`as const` tuples, `readonly X[]`, a whole `as const`
params object) in `populate`, `fields` and `sort`, in the `$in` and `$notIn` filters, and in the
`set`, `connect` and `disconnect` inputs of relations and multiple media. A readonly `populate` or
`fields` gives the same result as its mutable copy. Without strict types, the params do not change.

The JSDoc on each type gives the runtime reason. Without strict types, results keep develop's
`Result` type.

A document of a content type whose schema is not registered is `Modules.Documents.AnyDocument`:
`id`, `documentId`, and other values that are `unknown` with strict types and `any` without. A
package or a plugin that reads an application's content type, which it cannot see, gets one, as do
listeners of the `entry.*` events. Read a value by narrowing it (`typeof value === 'string'`,
`Array.isArray`). Or annotate the optional fields the code reads, and pin them with a runtime
test. Review workflows annotates its stage reads this way in `server/src/controllers/stages.ts`:
`Modules.Documents.AnyDocument & { strapi_stage?: { id: number } | null }`. A required field in the
annotation does not compile.

A blocks image node is not built from a file document as is. The file's scalars may be `null`,
which the node's required image fields reject, and its `formats` is a JSON value, where the node
takes an object. Check the required fields first, then copy them:

```ts
import type { Modules, Schema } from '@strapi/strapi';

type ImageNode = Extract<Schema.Attribute.BlocksValue[number], { type: 'image' }>;
type FileDocument = Modules.Documents.StrictResult<'plugin::upload.file', {}, 'published'>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toImageNode = (file: FileDocument): ImageNode | null => {
  const { name, url, hash, ext, mime, size, width, height, provider } = file;
  if (
    name === null ||
    url === null ||
    hash === null ||
    ext === null ||
    mime === null ||
    size === null ||
    width === null ||
    height === null ||
    provider === null
  ) {
    return null;
  }

  return {
    type: 'image',
    image: {
      name,
      url,
      hash,
      ext,
      mime,
      size,
      width,
      height,
      provider,
      alternativeText: file.alternativeText,
      caption: file.caption,
      formats: isRecord(file.formats) ? file.formats : null,
      previewUrl: file.previewUrl,
      provider_metadata: file.provider_metadata,
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
    },
    children: [{ type: 'text', text: '' }],
  };
};
```

`@strapi/types` exports no name for the image yet: `ImageNode['image']` names it.

### Document write inputs

With strict types, the `data` of Document Service `create`, `update` and `clone`, and of the core
service `create`, `update` and `createOrUpdate`, follows the entity validator
(`packages/core/types/src/modules/documents/params/write.ts`). The rules come from the modifiers
type generation already emits, `Schema.Attribute.Required` and `Schema.Attribute.DefaultTo`:

- The status of the call selects the mode. A draft of a draft and publish content type needs only
  its required repeatable components and dynamic zones. A published entry, or any entry without
  draft and publish, also needs the other required attributes, except those with a default.
- `null` is accepted on optional attributes, and on required ones in drafts. Repeatable components
  and dynamic zones never accept it.
- Required relations and media stay optional: the runtime enforces them only with
  `api.documents.strictRelations`.
- Media take the relation input formats (`MediaInputValue` in
  `packages/core/types/src/modules/documents/params/attributes/relations.ts`). A single media takes
  one file (an ID, `{ id }` or `{ documentId }`) or `null`. A multiple media takes an array of IDs or
  an array of objects, `null`, `connect` and `disconnect`, or `set`. `connect` takes no `position`:
  the runtime always appends the file. Two inputs compile but differ from relations at runtime:
  `connect` on create attaches no file to a multiple media
  ([#27989](https://github.com/strapi/strapi/issues/27989)), and an empty update (`{}`,
  `{ connect: [] }`, `{ disconnect: [] }`) unlinks every file;
  [#27116](https://github.com/strapi/strapi/pull/27116) fixes both. Code that reads a multiple media
  input narrows it with `Array.isArray` first. Without strict types, media inputs stay `any` and
  `any[]`. The deprecated Entity Service keeps these loose media inputs in both modes.
- An attribute with a `conditions.visible` rule is optional and nullable: a hidden field skips
  validation. Type generation marks it with `Schema.Attribute.Conditional`, with strict types only.
- `update` and `clone` require no key. On update, a component value with `id` is partial; a value
  without `id` creates a component and follows the create rules.
- `create` requires `data`.
- The core service defaults the status to `published`, so its writes follow the published rules
  unless the params pass `status: 'draft'`. `createOrUpdate` takes the update input, but its first
  call on an empty single type creates the entry: the create rules then apply at runtime, and the
  types do not check them.

A schema with unknown attributes, such as an unregistered or generic UID, keeps the shape of
develop's `Data.Input`. With strict types, each attribute value of an unregistered content type is
`unknown`: a write accepts any value, and nothing is typed when read back
([Document results](#document-results)). Component inputs keep their values. Without strict types,
the params keep develop's types. With strict types, type generation also writes the rule of each
attribute as a JSDoc line, which editors show on the input keys.

### Document Service middlewares

A middleware added with `strapi.documents.use((ctx, next) => …)` is typed in both modes by
`packages/core/types/src/modules/documents/middleware.ts`:

- `ctx` is a union over content types and actions. Checking `ctx.action` narrows `ctx.params` to
  the params of that action.
- `next()` resolves to the union of the results of every action, whatever the check on
  `ctx.action`: TypeScript does not narrow a function's result from a property of another value.
  Code that needs one action's result narrows the value at runtime, as the content releases
  middleware does with `'entries' in result && Array.isArray(result.entries)`
  (`server/src/middlewares/documents.ts`).

## License-gated contracts

Some services and controllers exist only under a license. Strapi registers them when the license
that verifies at boot lists their feature: `ee.init` reads `STRAPI_LICENSE` or `license.txt` at
the start of `register()`, and each gated package picks what it registers once, when it loads.
A later change, such as the online license check, `ee.disable` or `ee.update`, registers or
removes nothing. "Licensed" in the types therefore means "listed in the license the application
boots with". The types cannot check that license: the application states it.

### Listing the application's features

With strict types, an application lists the features it builds against in `config/typescript.ts`:

```ts
// config/typescript.ts
import type { Core } from '@strapi/strapi';

export default {
  strictTypes: true,
  licensedFeatures: ['review-workflows', 'cms-content-releases'],
} satisfies Core.Config.TypeScript;
```

- `Core.Config.TypeScript` types each name against the feature inventory, so a typo fails with
  TS2820 and a "Did you mean" suggestion. Type generation does not check the names, so a
  configuration file without the type is not checked.
- Type generation writes the license scope into `types/generated/strict.d.ts`:
  `Strapi.Registries.Settings` gets `licenses: 'declared'`, and `Strapi.Registries.LicensedFeatures`
  gets one `true` entry per listed name, or no entry when the key is unset.
- `'licensed'` stands for any license that verifies at boot, whatever its features: the admin EE
  edition and seats depend on it. Every listed feature implies it. List it alone for a license
  with no feature.
- With strict types, type generation follows `licensedFeatures` only, never the license it boots
  with: for service and controller contracts, and for the attributes a package adds to content
  types under a license (`strapi_stage` and `strapi_assignee` of review workflows, read
  [Content-type schemas](#content-type-schemas)). Generated files are then the same on every
  machine. Admin registers the `admin::audit-log` content type in every edition, so type generation
  writes it with or without a license.
- Without strict types, nothing changes: `licensedFeatures` is ignored, lookups keep
  `Core.Service` and `Core.Controller`, and generated schemas follow the license type generation
  boots with, as in previous releases.

### Program states

A gated registry entry is `Core.Licensed<Gate, T>`, or `Core.LicensedExtension<CE, EE>` for a
contract that the admin EE edition merges over its CE implementation. What it resolves to depends
on the program:

| Program                                                                 | `Core.Licensed<Gate, T>` | `Core.LicensedExtension<CE, EE>`      |
| ----------------------------------------------------------------------- | ------------------------ | ------------------------------------- |
| A package, a plugin, or any program without the generated `strict.d.ts` | `T \| undefined`         | CE, with the EE-only members optional |
| An application with strict types and no `licensedFeatures`              | `undefined`              | CE                                    |
| An application that lists `Gate` (or any feature, for `'licensed'`)     | `T`                      | EE                                    |
| An application that lists other features, not `Gate`                    | `undefined`              | EE                                    |

`Core.LicenseScope` is `'declared'` in a program that loads the generated `strict.d.ts` and
`'unknown'` elsewhere, and `Core.LicenseState<Gate>` is `'on'`, `'off'` or `'unknown'`. An entry is
never `never`, which would hide misuses. `packages/core/types/src/core/license.ts` holds these
types.

### Applications

- An application deployed to both the Community and the Enterprise Edition lists the feature and
  keeps its runtime check, e.g. `strapi.ee.features.isEnabled('review-workflows')`, before it calls
  a gated contract. The types then give `T` and do not require the check: without the feature,
  the lookup still returns `undefined` at runtime.
- In an application that does not list a feature, defensive code on its contracts fails, e.g.
  `strapi.service('plugin::review-workflows.workflows')?.getAssignedWorkflow(…)` gives TS2339
  "Property 'getAssignedWorkflow' does not exist on type 'never'". The lookup is `undefined`, so
  `?.` and `if` checks narrow it to `never`: the types say the contract never exists in this
  application. List the feature in `licensedFeatures` when the application runs with it, or remove
  the code.
- The audit logs controller, `admin::audit-logs`, is
  `Core.Licensed<'audit-logs', Contract | undefined>`: admin also leaves it out when
  `admin.auditLogs.enabled` is `false`, so it stays possibly `undefined` in an application that
  lists `audit-logs`, and code checks it before calling it.
- With strict types, `strapi.ee.features.isEnabled` and `get`, and the `feature` of
  `strapi.ee.entitlements.register`, accept a runtime `string` but reject a literal name that is not
  in the inventory. `get` types the options of an inventory feature and returns no `string`.
  Without strict types, they keep develop's signatures.

### Package authors

- Wrap a gated entry in `Core.Licensed<'<feature>', Contract>`, e.g.
  `'plugin::review-workflows.workflows': Core.Licensed<'review-workflows', WorkflowsService>`, never
  in a bare `Contract | undefined`. The gate must be a name of the inventory or `'licensed'`.
  Content releases, review workflows and content history wrap every entry they register under
  their feature.
- A service or controller that the admin EE edition merges over its CE implementation registers
  `Core.LicensedExtension<CE, EE>`, e.g. `admin::user`. EE-only admin services, such as
  `admin::seat-enforcement`, register `Core.Licensed<'licensed', Contract>`.
- Never declare `Strapi.Registries.LicensedFeatures` or `Settings.licenses` in published source.
  Only type generation writes them, into an application's `strict.d.ts`: a published declaration
  would set the license scope of every program that loads it. `yarn test:types:registries` fails
  when a published declaration augments either.
- A package program has no license scope, so it sees `Contract | undefined` and checks the lookup
  result. Code that runs only under the license states it locally: review workflows'
  `getService` returns `NonNullable<Core.ServiceFor<…>>`, and admin EE code casts lookups to
  `EnterpriseServices`: an EE shape does not always extend the registered contract (the EE role
  service's `create` returns a role without `documentId`), so a type argument does not fit.
- A new feature joins the inventory, `Strapi.Registries.LicenseFeatures` in
  `packages/core/types/src/index.ts`, with the options its readers expect. The inventory lives in
  `@strapi/types` because one package checks the feature of another, e.g. admin's EE metrics read
  `cms-content-releases`.
- Declare an attribute that exists only under a license in
  `Strapi.Registries.LicensedContentTypeAttributes`, as described in
  [Content-type schemas](#content-type-schemas).

## Keeping types unchanged without strict mode

Without strict mode, the exported types of `@strapi/types` and `@strapi/strapi` print exactly like
the previous release's: same parameters, same results, same imports (for example `Strapi.log` reads
`Logger` from `@strapi/logger`). Other packages may change their types, but never narrow what they
accept or return. Completion lists of registered names are a strict mode feature: without strict
mode, `strapi.service(uid)` takes `UID.Service` and `strapi.policy(name)` takes `string`, even when
registries declare names.

A type in `@strapi/types` or `@strapi/strapi` that behaves differently in strict mode resolves
both shapes from `IsStrict` (`packages/core/types/src/core/strictness.ts`). Other packages read the
same switch as `Core.IsStrict`:

```ts
type Lookup = IsStrict extends false ? LegacyLookup : StrictLookup;
```

The legacy shape is the previous release's type, copied as is. When the published type is an alias
that applications see, such as `Params.Create`, keep the alias and gate inside it: a `never` key or
an `unknown` intersection member without strict types. A conditional at the top of the alias
resolves to its legacy branch, which prints under another name and changes the strict-off surface. The strict-off parity fixtures in
`tests/types/registries/fixtures/parity-*.ts` pin that shape: they must compile against both the
current code and the merge base with develop. `tests/types/registries/program-shape.test.cjs`
compiles them against the current code, and `yarn test:types:strict-off` against the merge base.

Package code tied to its contract gates a type the same way, with the strict side first:
`Core.IsStrict extends true ? <strict> : <legacy>`. Take the strict side from the contract, e.g.
`Parameters<XService['m']>[0]` or `ReturnType<XService['m']>`, never from the implementation's
own inferred type. Copy the legacy side verbatim from the line you replace. Gate:

- a compound `any` annotation, such as `{ data: any }`, `Record<string, any>` or `any[]`;
- an explicit `any` result, and a local whose type flows into an inferred result;
- a result that comes from `this.<member>(…)`. Inside a tied member, `this` is the contract with
  strict types and the contract with `any` results without, so write the result through a gate
  with develop's inferred result as the legacy side. A generic contract member cannot be named
  that way: leave its result unwritten, so the type without strict mode widens to `any`.

Check the change on the resolved types, not on the declaration text: gated lines print
differently in the emitted `.d.ts` files, but must resolve to the same types without strict mode.
`yarn test:types:strict-off` compares the resolved types with the merge base with develop.

## Verifying changes

Build changed packages before running `yarn test:ts`, because consumers use emitted declarations.
`yarn test:types:registries` runs the published-contract tests separately. They check Bundler,
Node, and NodeNext resolution, both switch states, declaration order, application overrides,
editor completions, generated application modules in CommonJS and ECMAScript module
applications, and accidental publication of strict activation. CI runs these checks
after the monorepo build.

`yarn test:types:strict-off` runs the strict-off parity checks (`tests/types/strict-off-parity`).
They compare this checkout with its merge base with develop (`git merge-base origin/develop HEAD`),
the commit the change starts from, so commits that land on develop after it never show up. They
read declarations and type generators, without an application, and without `Settings.strict`.
The first three compare the types and the generated files of both checkouts, the last one compiles
application code against the merge base:

- `any.cjs`: every `any` that the merge base declares in the exported types of `@strapi/strapi` and
  `@strapi/types` (members, signature parameters and results, index signatures, 4 levels deep) is
  still `any`. Applications and plugins read and assign these `any`s.
- `surface.cjs`: every export of `@strapi/strapi`, and every Strapi type it reaches, prints the same
  or adds to it. A new export, a new optional member and a new type parameter with a default pass;
  a removed or changed export, member (its type, optionality or `readonly` modifier), signature or
  type parameter, and a new required member, fail. So does a new member next to an `any` index
  signature: a read of that name, such as `strapi.config.server`, was `any`. A generic export is
  compared at its constraints, and at its defaults when every type parameter has one. Types print
  with their export path (`Core.Service`), so moving a type to another file changes nothing.
  `--out <dir>` writes both surfaces, `--verbose` lists the additions.
- `typegen.cjs`: the merge base's and this checkout's `@strapi/typescript-utils` generators write
  the same files for fixed registered schemas (`typegen/schemas.json`), with the artifacts that
  `strapi ts:generate-types` passes without `typescript.strictTypes`.
- `fixtures.cjs`: the strict-off parity fixtures (`registries/fixtures/parity-*.ts`) compile against
  the declarations of the merge base, in the programs and with the options that
  `program-shape.test.cjs` compiles them with against this checkout, without registry contracts.
  It fails on a fixture that follows this checkout instead of develop: a `@ts-expect-error` on an
  `any` that this checkout narrowed is an unused directive there. A parity fixture can therefore not
  use a type that only this checkout has.

The policy accepts additions, so nothing is recorded or cleaned up when a change adds to the types,
and the checks keep working on develop: there, a pull request's merge base is the develop commit it
starts from. Each check prints what changed, with the baseline's and the head's types.

A change that is not an addition fails these checks, also when it is deliberate. Put it behind
strict types (keep develop's type as the legacy side of the gate), or defer it to the next major.

The merge base must be built. Build the head checkout, then run:

```bash
yarn test:types:strict-off --build-base
```

It extracts the merge base with `git archive` outside the repository, installs it, builds the
declarations of `@strapi/types`, `@strapi/core`, `@strapi/strapi` and the workspaces they import,
and `@strapi/typescript-utils`, and keeps a copy of those (a few megabytes) in the system temporary
directory. Third-party packages resolve from this checkout, so a dependency update never reads as a
change of Strapi's types. Later runs reuse the copy until the merge base changes, for example after
a rebase on develop: then the checks name the command again. CI runs the four checks in the
`typescript` job, and caches the copy by merge base commit. `--base-dir <dir>` keeps it elsewhere,
and `--baseline <checkout>` compares with a checkout you built yourself. Each check also runs alone:
`yarn test:types:strict-off:any`, `:surface`, `:typegen` and `:fixtures`.

Application code that must keep compiling without strict types is a strict-off parity fixture in
`tests/types/registries/fixtures/parity-*.ts` (read above). Write it from develop's behavior:
`fixtures.cjs` compiles it against the merge base.

`packages/core/types/tests/strict-off/*.ts` also pins the exported types with `Equal` assertions
that `yarn workspace @strapi/types test:ts` compiles without strict mode: add one for each new type
that `IsStrict` gates. Compare with develop's type written out (the `Develop*` shapes of
`helpers.ts`, or a literal type), not with the head's alias: a pin against `Core.Service` stays
green when `Core.Service` itself changes. An exported `any` of develop needs no hand-written pin
when the any check pins it (`node tests/types/strict-off-parity/any.cjs --list` prints the
positions); pin the ones it does not reach: a lookup with a registered name, a generic type's
instantiation, and a read of a name through an index signature. The any check pins
`Core.Strapi['config'][string]`, not `strapi.config.server`: a typed `server?` member next to the
index signature keeps the first `any` and narrows the second. The surface check fails on such a
member, and the hand-written pin fails in `yarn test:ts`, which needs no merge base build.

Each package that registers contracts checks them in two places:

- `server/src/types/registries.test.ts` holds compile-only assertions. The server `tsconfig.json`
  includes it, so `yarn test:ts` checks it in strict mode. `tsconfig.build.json` excludes
  `**/*.test.ts`. Its `@ts-expect-error` lines are the negative controls.
- `tests/types/registries/fixtures/<package>-adoption.ts` checks the same lookups from an
  application, with strict mode on. `<package>-adoption-permissive.ts` checks that loading the
  contracts without strict mode keeps develop's permissive lookups.
  `tests/types/registries/consumer.test.cjs` compiles both, in each resolution: it lists every
  fixture whose first line is `// @program <files>` and compiles it after those files, and a strict
  one also with `noPropertyAccessFromIndexSignature`. Tests that compose several programs or vary
  compiler options are in `program-shape.test.cjs`.

The fixtures assert a lookup with [expect-type](https://github.com/mmkal/expect-type):
`expectTypeOf(lookup).toEqualTypeOf<T>()`. It checks that the two types are identical, so it rejects
`any` at any depth and the error type of an unresolved import, which `lookup satisfies T` accepts.
`.branded.toEqualTypeOf<T>()` is weaker: it accepts two types that are assignable to each other, and
an `any` inside an array, a tuple, a parameter or a `Promise`. Use it only where the lookup is not
identical to `T` (an intersection with the same members, a `string` union that keeps literals for
completion), with a comment that names the difference. A check that is loose on purpose (a contract
that must resolve to a function, not to its whole signature) uses
`expectTypeOf(lookup).not.toBeAny()` and `.toExtend<T>()`, with a comment that says why. Keep
`satisfies` for a value written in the fixture (an object literal checked against a config type),
and `@ts-expect-error` for a negative check.

Applications get typed `strapi.service(uid)` and `strapi.controller(uid)` lookups from type
generation with `typescript.strictTypes`. Read
[Strict service contracts](../packages/core/types/type-system/02-concepts/03-public-registry.mdx#strict-service-contracts-typescriptstricttypes).
