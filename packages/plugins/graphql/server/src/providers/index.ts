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
 * Resolves a GraphQL provider by full package name/path (for example
 * "@strapi/provider-graphql-yoga") or a pre-loaded provider module object.
 * Defaults to `@strapi/provider-graphql-yoga` when `provider` is omitted.
 */
export const resolveGraphQLProvider = (
  provider?: string | GraphQLProviderModule
): GraphQLProviderModule => {
  if (isProviderModule(provider)) {
    return provider;
  }

  const resolvedProvider = provider === undefined ? DEFAULT_GRAPHQL_PROVIDER : provider;

  if (typeof resolvedProvider !== 'string' || resolvedProvider.trim() === '') {
    throw new Error(
      'GraphQL plugin requires a valid provider (for example: provider: "@strapi/provider-graphql-yoga"). Install the provider package or pass a provider module directly.'
    );
  }

  const trimmed = resolvedProvider.trim();

  let loaded: unknown;
  try {
    loaded = require(trimmed);
  } catch (err) {
    const newError = new Error(
      `Could not load GraphQL provider "${provider}". Make sure "${trimmed}" is installed.`
    );
    if (err instanceof Error) {
      newError.stack = err.stack;
    }
    throw newError;
  }

  let resolved: unknown = loaded;
  if (
    !isProviderModule(loaded) &&
    typeof loaded === 'object' &&
    loaded !== null &&
    'default' in loaded
  ) {
    resolved = (loaded as { default: unknown }).default;
  }

  if (!isProviderModule(resolved)) {
    throw new Error(`GraphQL provider "${provider}" does not export an init() function.`);
  }

  return resolved;
};

export const createGraphQLProvider = async (
  provider: string | GraphQLProviderModule | undefined,
  options: GraphQLProviderInitOptions
): Promise<GraphQLProviderInstance> => {
  const providerModule = resolveGraphQLProvider(provider);
  return providerModule.init(options);
};
