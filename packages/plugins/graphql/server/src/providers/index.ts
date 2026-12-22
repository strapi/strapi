import yogaProvider from '@strapi/provider-graphql-yoga';

import type {
  GraphQLProviderInitOptions,
  GraphQLProviderInstance,
  GraphQLProviderModule,
} from './types';

export type {
  GraphQLProviderInitOptions,
  GraphQLProviderInstance,
  GraphQLProviderModule,
  StrapiGraphQLContext,
} from './types';

export const DEFAULT_GRAPHQL_PROVIDER = '@strapi/provider-graphql-yoga';

const isProviderModule = (value: unknown): value is GraphQLProviderModule =>
  typeof value === 'object' &&
  value !== null &&
  'init' in value &&
  typeof (value as GraphQLProviderModule).init === 'function';

/**
 * Resolves a GraphQL provider module.
 * Defaults to the internally imported `@strapi/provider-graphql-yoga` when `provider` is omitted.
 * String provider names are not supported in v6 — import the provider package directly.
 */
export const resolveGraphQLProvider = (provider?: GraphQLProviderModule): GraphQLProviderModule => {
  if (provider === undefined) {
    return yogaProvider;
  }

  if (isProviderModule(provider)) {
    return provider;
  }

  if (typeof provider === 'string') {
    throw new Error(
      `String GraphQL provider names ("${provider}") are not supported in v6. Import the provider directly in config/plugins.ts (for example: import { createProvider } from '@strapi/provider-graphql-yoga'; provider: createProvider()).`
    );
  }

  throw new Error(
    'GraphQL plugin requires a valid provider module exporting an init() function (for example: import { createProvider } from "@strapi/provider-graphql-yoga"; provider: createProvider()).'
  );
};

export const createGraphQLProvider = async (
  provider: GraphQLProviderModule | undefined,
  options: GraphQLProviderInitOptions
): Promise<GraphQLProviderInstance> => {
  const providerModule = resolveGraphQLProvider(provider);
  return providerModule.init(options);
};
