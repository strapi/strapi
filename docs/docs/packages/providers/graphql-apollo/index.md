---
title: '@strapi/provider-graphql-apollo'
sidebar_label: 'graphql-apollo'
description: 'Apollo Server 5 provider for @strapi/plugin-graphql using executeHTTPGraphQLRequest with no Koa adapter.'
package: '@strapi/provider-graphql-apollo'
tags: [backend, providers]
status: draft
---

## Purpose

`@strapi/provider-graphql-apollo` serves a Strapi GraphQL schema using `@apollo/server` v5. It calls `server.executeHTTPGraphQLRequest` directly to implement the Web Fetch `fetch(request, context)` contract, removing the need for `@as-integrations/koa` or any Koa packages.

## Configuration

Set `provider: '@strapi/provider-graphql-apollo'` in your GraphQL plugin config and pass Apollo Server 5 options (such as `plugins`, `validationRules`, or `cache`) under `providerOptions`.

## Key behaviors

- Starts `ApolloServer` in `init()` and stops it in `destroy()`.
- Maps Strapi's `landingPage` boolean to `ApolloServerPluginLandingPageLocalDefault` or `ApolloServerPluginLandingPageProductionDefault`.
- Returns Apollo Sandbox CSP directives from `getCspDirectives()` when `landingPage` is enabled, and `{}` when disabled.
- Streams chunked responses as a Web `ReadableStream`.

## Related

- [@strapi/plugin-graphql](../../plugins/graphql/index.md)
