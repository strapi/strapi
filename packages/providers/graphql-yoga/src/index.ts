import { createYoga, isAsyncIterable, type YogaServerOptions, type Plugin } from 'graphql-yoga';
import { GraphQLError, type GraphQLSchema, type ValidationRule } from 'graphql';
import type { Providers } from '@strapi/types';

type YogaInitOptions = Providers.GraphQL.InitOptions<
  Record<string, unknown>,
  GraphQLSchema,
  ValidationRule,
  unknown
>;

export type YogaProviderOptions = Omit<
  YogaServerOptions<Providers.GraphQL.Context, Record<string, unknown>>,
  'schema' | 'graphqlEndpoint'
>;

const toGraphQLError = (
  formatted: Providers.GraphQL.FormattedError,
  original: GraphQLError
): GraphQLError => {
  if (
    formatted instanceof GraphQLError &&
    (formatted.nodes != null || formatted.source != null || original.source == null)
  ) {
    return formatted;
  }

  const next = new GraphQLError(formatted.message, {
    nodes: original.nodes,
    source: original.source,
    positions: original.positions,
    extensions: formatted.extensions,
    path: formatted.path,
  });

  if (formatted.locations != null) {
    Object.defineProperty(next, 'locations', {
      value: formatted.locations,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return next;
};

const formatExecutionResultErrors = <T extends { errors?: ReadonlyArray<GraphQLError> }>(
  result: T,
  formatError: YogaInitOptions['formatError']
): T => {
  if ('errors' in result && Array.isArray(result.errors) && result.errors.length > 0) {
    const formattedErrors = result.errors.map((err) =>
      toGraphQLError(formatError(err.toJSON(), err), err)
    );
    return {
      ...result,
      errors: formattedErrors,
    };
  }

  return result;
};

async function* mapAsyncIterable<T>(
  iterable: AsyncIterable<T>,
  mapper: (value: T) => T
): AsyncIterable<T> {
  for await (const item of iterable) {
    yield mapper(item);
  }
}

const createStrapiYogaPlugin = (
  validationRules: ReadonlyArray<ValidationRule>,
  formatError: YogaInitOptions['formatError']
): Plugin<Providers.GraphQL.Context> => ({
  onValidate({ addValidationRule }) {
    for (const rule of validationRules) {
      addValidationRule(rule);
    }
  },
  onExecutionResult({ result, setResult }) {
    if (result == null) {
      return;
    }

    if (isAsyncIterable(result)) {
      setResult(mapAsyncIterable(result, (item) => formatExecutionResultErrors(item, formatError)));
      return;
    }

    const formatted = formatExecutionResultErrors(result, formatError);
    if (formatted !== result) {
      setResult(formatted);
    }
  },
});

const init = async (options: YogaInitOptions): Promise<Providers.GraphQL.Provider> => {
  const { schema, endpoint, landingPage, validationRules, formatError, providerOptions } = options;
  const yogaOptions = (providerOptions ?? {}) as YogaProviderOptions;
  const userPlugins = Array.isArray(yogaOptions.plugins) ? yogaOptions.plugins : [];

  const yoga = createYoga<Providers.GraphQL.Context>({
    // Disable Yoga's built-in CORS by default so Strapi's global strapi::cors remains authoritative
    cors: false,
    graphiql: landingPage,
    maskedErrors: false,
    ...yogaOptions,
    schema,
    graphqlEndpoint: endpoint,
    // Register Strapi's plugin after user plugins so Strapi's formatError sanitization runs last.
    plugins: [...userPlugins, createStrapiYogaPlugin(validationRules, formatError)],
  });

  const playgroundEnabled =
    yogaOptions.graphiql !== undefined ? Boolean(yogaOptions.graphiql) : landingPage;

  return {
    async fetch(request: Request, context: Providers.GraphQL.Context): Promise<Response> {
      return yoga.fetch(request, context);
    },
    isPlaygroundEnabled() {
      return playgroundEnabled;
    },
    getCspDirectives(): Record<string, string[]> {
      if (!playgroundEnabled) {
        return {};
      }
      return {
        'script-src': ["'self'", "'unsafe-inline'", 'https://unpkg.com'],
        'style-src': ["'self'", "'unsafe-inline'", 'https://unpkg.com'],
        'img-src': ["'self'", 'data:'],
      };
    },
  };
};

export const createProvider = (
  options: YogaProviderOptions = {}
): Providers.GraphQL.Factory<Record<string, unknown>, GraphQLSchema, ValidationRule, unknown> => ({
  init: (initOptions) =>
    init({
      ...initOptions,
      providerOptions: {
        ...options,
        ...(initOptions.providerOptions ?? {}),
      },
    }),
});

const provider = createProvider();

export default provider;
