---
title: '@strapi/provider-graphql-yoga'
sidebar_label: 'graphql-yoga'
description: 'GraphQL Yoga v6 provider for @strapi/plugin-graphql using the Web Fetch API.'
package: '@strapi/provider-graphql-yoga'
tags: [backend, providers]
status: draft
---

## Purpose

`@strapi/provider-graphql-yoga` is the default GraphQL provider installed directly by `@strapi/plugin-graphql`. It serves a Strapi GraphQL schema using `graphql-yoga` v6 and implements the framework-agnostic `fetch(request, context)` contract with no Koa or HTTP-framework adapter packages.

## Configuration

`@strapi/plugin-graphql` defaults `provider` to `'@strapi/provider-graphql-yoga'`, so it works out of the box with no extra install or config. Pass any `graphql-yoga` options (such as Envelop `plugins` or `graphiql` settings) under `providerOptions`.

## Key behaviors

- Delegates `fetch(request, context)` directly to `yoga.fetch(request, context)`.
- Disables Yoga's built-in CORS (`cors: false`) by default so Strapi's global `strapi::cors` middleware stays authoritative unless overridden in `providerOptions`.
- Registers Strapi's `validationRules` (`onValidate`) and `formatError` (`onExecutionResult`, covering parse, validation, and execution errors) via a Yoga plugin registered after user plugins so Strapi error sanitization always runs last.
- Maps Strapi's `landingPage` boolean to `graphiql` by default and returns GraphiQL CSP directives (`https://unpkg.com`) from `getCspDirectives()` when enabled.

## Related

- [@strapi/plugin-graphql](../../plugins/graphql/index.md)
