---
title: '@strapi/provider-graphql-yoga'
sidebar_label: 'graphql-yoga'
description: 'GraphQL Yoga v6 provider for @strapi/plugin-graphql using the Web Fetch API.'
package: '@strapi/provider-graphql-yoga'
tags: [backend, providers]
status: draft
---

## Purpose

`@strapi/provider-graphql-yoga` serves a Strapi GraphQL schema using `graphql-yoga` v6. It implements the framework-agnostic `fetch(request, context)` contract with no Koa or HTTP-framework adapter packages.

## Configuration

Set `provider: '@strapi/provider-graphql-yoga'` in your GraphQL plugin config and pass any `graphql-yoga` options (such as Envelop `plugins` or `graphiql` settings) under `providerOptions`.

## Key behaviors

- Delegates `fetch(request, context)` directly to `yoga.fetch(request, context)`.
- Registers Strapi's `validationRules` (`onValidate`) and `formatError` (`onExecutionResult`, covering parse, validation, and execution errors) via a Yoga plugin.
- Maps Strapi's `landingPage` boolean to `graphiql` by default.

## Related

- [@strapi/plugin-graphql](../../plugins/graphql/index.md)
