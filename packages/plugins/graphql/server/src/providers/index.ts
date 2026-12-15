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

const SHORT_PROVIDER_NAME_RE = /^[a-z0-9-]+$/;

const isProviderModule = (value: unknown): value is GraphQLProviderModule =>
  typeof value === 'object' &&
  value !== null &&
  'init' in value &&
  typeof (value as GraphQLProviderModule).init === 'function';

/**
 * Resolves a GraphQL provider by short name (e.g. "yoga" -> "@strapi/provider-graphql-yoga"),
 * full package name/path, or a pre-loaded provider module object.
 */
export const resolveGraphQLProvider = (
  provider: string | GraphQLProviderModule
): GraphQLProviderModule => {
  if (isProviderModule(provider)) {
    return provider;
  }

  if (typeof provider !== 'string' || provider.trim() === '') {
    throw new Error(
      'GraphQL plugin requires a configured provider (for example: provider: "yoga", "apollo", or "http"). Install the matching @strapi/provider-graphql-* package.'
    );
  }

  const trimmed = provider.trim();
  const normalized = trimmed.toLowerCase();
  let modulePath = trimmed;

  if (SHORT_PROVIDER_NAME_RE.test(normalized)) {
    try {
      modulePath = require.resolve(`@strapi/provider-graphql-${normalized}`);
    } catch (error) {
      if (
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'MODULE_NOT_FOUND'
      ) {
        modulePath = trimmed;
      } else {
        throw error;
      }
    }
  }

  let loaded: unknown;
  try {
    loaded = require(modulePath);
  } catch (err) {
    const newError = new Error(
      `Could not load GraphQL provider "${provider}". Make sure "@strapi/provider-graphql-${normalized}" (or "${provider}") is installed.`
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
  provider: string | GraphQLProviderModule,
  options: GraphQLProviderInitOptions
): Promise<GraphQLProviderInstance> => {
  const providerModule = resolveGraphQLProvider(provider);
  return providerModule.init(options);
};
