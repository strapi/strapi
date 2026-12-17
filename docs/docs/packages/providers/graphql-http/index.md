---
title: '@strapi/provider-graphql-http'
sidebar_label: 'graphql-http'
description: 'Minimal GraphQL-over-HTTP spec provider for @strapi/plugin-graphql.'
package: '@strapi/provider-graphql-http'
tags: [backend, providers]
status: draft
---

## Purpose

`@strapi/provider-graphql-http` serves a Strapi GraphQL schema using `graphql-http/lib/use/fetch`, the GraphQL Foundation's reference implementation of the GraphQL-over-HTTP specification.

## Configuration

Set `provider: '@strapi/provider-graphql-http'` in your GraphQL plugin config and pass `graphql-http` handler options under `providerOptions`.

## Key behaviors

- Strict GraphQL-over-HTTP compliance with minimal dependencies.
- `isPlaygroundEnabled()` always returns `false` because `graphql-http` intentionally ships no playground UI.
- Applies Strapi's `validationRules` and `formatError` across parse, validation, and execution errors, even when custom `providerOptions.validationRules` or `providerOptions.formatError` are configured.

## Related

- [@strapi/plugin-graphql](../../plugins/graphql/index.md)
