---
title: '@strapi/core'
sidebar_label: 'core'
description: 'Server runtime of Strapi: the Strapi class, container, providers, registries, loaders, Document Service, HTTP server and core-api factories.'
package: '@strapi/core'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
---

## Purpose

`@strapi/core` is the server runtime. It defines the `Strapi` class and starts, runs and stops a Strapi application. It loads the configuration, the plugins, the APIs, the components and the middlewares. It hosts the core services, for example the Document Service, the HTTP server, the event hub, webhooks and the MCP server. It runs on the server only.

Applications do not import it directly. They import `@strapi/strapi`, which re-exports `@strapi/core`. Plugins get the `strapi` instance as a parameter. CLI commands call `createStrapi()` and `compileStrapi()`.

## Key concepts

### The `Strapi` class and the container

`Strapi` extends `Container`, a small service locator with `add`, `get` and `has`. The constructor loads the configuration and adds the core services to the container. `createStrapi()` in [`src/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/index.ts) builds the instance. Read [Container and registries](../../../architecture/03-container-and-registries.md). Code: [`src/Strapi.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/Strapi.ts) and [`src/container.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/container.ts).

### Providers

A provider is an object with optional `init`, `register`, `bootstrap` and `destroy` functions, created with `defineProvider`. The `providers` array in `src/providers/index.ts` sets the call order. Providers add the registries, the admin, the core store, the session manager, webhooks, telemetry, cron and the MCP server to the container. They are not the same as the packages in `packages/providers/`. Read [Server lifecycle](../../../architecture/02-server-lifecycle.md).

### Registries

Registries store the artifacts that plugins, APIs and the application define: content types, components, services, controllers, policies, middlewares, hooks and others. Each artifact has a UID with a namespace such as `api::` or `plugin::`. The `registries` provider adds them to the container. Code: [`src/registries`](https://github.com/strapi/strapi/tree/develop/packages/core/core/src/registries).

### Loaders and modules

Loaders read plugins, APIs, components, middlewares, policies, sanitizers and validators from disk and from `node_modules` into the registries. A plugin or an API becomes a module (`createModule`), which runs its own `register`, `bootstrap` and `destroy`. Code: [`src/loaders`](https://github.com/strapi/strapi/tree/develop/packages/core/core/src/loaders) and [`src/domain/module`](https://github.com/strapi/strapi/tree/develop/packages/core/core/src/domain/module). See [Extension points](../../../architecture/04-extension-points.md).

### Application entry (`src/index`)

An application's `src/index` module exports `register`, `bootstrap` and `destroy`, all optional. `src/loaders/src-index.ts` stores its default export in `strapi.app` and stops the application on any other key. The `registries` provider runs it first in `register`, before any plugin or application lifecycle. At runtime `strapi.app` is `undefined` before the loader runs, when the application has no `src/index` or no default export in it, and after `destroy`. Its tests are in `src/loaders/__tests__/src-index.vitest.test.ts`. Its type stays `any`, so that existing apps and plugins that read or assign it keep compiling: a type test in `@strapi/types` pins it. With `typescript.strictTypes`, `Core.Strapi['app']` and the `Strapi` class field are `Core.AppModule | undefined`; the `any` pins of `@strapi/types` (`src/core/__tests__/app-module.test.ts`) and `@strapi/core` (`src/__type-tests__/define-app.test.ts`) run in the strict-off program of their package (`tsconfig.strict-off.json`). `defineApp` in `src/define-app.ts` types this module and returns the object it was given. It is a root export, available as `defineApp` from `@strapi/strapi`, and the `create-strapi-app` templates use it. `Core.AppModule` is the type of the `src/index` export. Each of its lifecycles is a `Core.AppLifecycle`: the call shape of a plugin lifecycle, with `this: void`, because Strapi calls it detached from the module. `Core.Module` is the loaded plugin server module: required lifecycles, plus routes, controllers and services.

### Core services

Core services live in [`src/services`](https://github.com/strapi/strapi/tree/develop/packages/core/core/src/services). They are not in the `services` registry. Examples are the Document Service (`strapi.documents`), the HTTP `server`, `eventHub`, `webhookRunner`, `entityValidator` and `content-api`. The `db` entry creates the `Database` from `@strapi/database`. The `config` service holds the configuration that the loader reads from the `config/` folder of the application. Read [Document write path](../../../architecture/05-document-write-path.md), [Event hub](./event-hub.md), [MCP server](./mcp-server.md), [Localization provider](./localization.md), [Server-side telemetry](./telemetry.md), [Configuration](./configuration/00-intro.md) and [Recommended security defaults](./configuration/01-security-defaults.md).

### HTTP server

The `server` service wraps a Koa app. It builds the route managers for the admin API and the Content API, and it registers the middlewares and the routes at `bootstrap`. Code: [`src/services/server`](https://github.com/strapi/strapi/tree/develop/packages/core/core/src/services/server). Read [HTTP request path](../../../architecture/06-http-request-path.md).

### Core API factories

`createCoreController`, `createCoreService`, `createCoreRouter` and `createCoreValidator` in `src/factories.ts` build the default controller, service, router and validator of a content type. A user extends the default with a config object or callback. `createCoreController` and `createCoreService` infer the custom actions from the config, and type `this` in it from a separate `TThis` type parameter: with strict types, a method that returns a value computed from `this` would otherwise fix the inferred type to its constraint and drop the custom actions (`Core.CoreAPI.Controller.FactoryConfig`). Without strict types, `createCoreService` keeps the signature it had before strict types, with no overload and no `TThis`: any other signature can change how TypeScript types `this` in the config, and a custom sibling read through `this` would get its own type instead of `any`. `createUploadProvider`, also in `src/factories.ts`, types an upload provider module that an application writes and returns it unchanged (see [Providers](../upload/01-backend/00-providers.md)). The exports are available as `factories` from `@strapi/strapi`. Code: [`src/core-api`](https://github.com/strapi/strapi/tree/develop/packages/core/core/src/core-api).

### Enterprise Edition gate

`strapi.EE` reads `utils.ee.isEE`. The license check runs in `bootstrap()`, after the schema sync. Code: [`src/ee`](https://github.com/strapi/strapi/tree/develop/packages/core/core/src/ee). Read [Enterprise Edition](../../../architecture/09-enterprise-edition.md).

## Related

- [Architecture overview](../../../architecture/index.md): where the runtime fits in the monorepo.
- [Server lifecycle](../../../architecture/02-server-lifecycle.md): boot order of providers, loaders and modules.
- [Container and registries](../../../architecture/03-container-and-registries.md): container keys and registry rules.
- [Glossary](../../../architecture/11-glossary.md): naming traps for provider, service, module and hook.
- [Future flags](../../../architecture/10-future-flags.md): opt-in features that the runtime reads.
- [`@strapi/strapi`](../strapi/index.md): entry package that re-exports this one.
- [`@strapi/database`](../database/index.md): `strapi.db`.
- [`@strapi/types`](../types/index.md): the `Core.Strapi` type and the `Modules.*` contracts.
- [`@strapi/admin`](../admin/index.md): loaded by the `admin` provider.
