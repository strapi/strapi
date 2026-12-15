import { createYoga, type YogaServerOptions, type Plugin } from 'graphql-yoga';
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

const createStrapiYogaPlugin = (
  validationRules: ReadonlyArray<ValidationRule>,
  formatError: YogaInitOptions['formatError']
): Plugin<Providers.GraphQL.Context> => ({
  onValidate({ addValidationRule }) {
    for (const rule of validationRules) {
      addValidationRule(rule);
    }
  },
  onExecute() {
    return {
      onExecuteDone({ result, setResult }) {
        if ('errors' in result && Array.isArray(result.errors) && result.errors.length > 0) {
          const formattedErrors = result.errors.map((err) =>
            toGraphQLError(formatError(err.toJSON(), err), err)
          );
          setResult({
            ...result,
            errors: formattedErrors,
          });
        }
      },
    };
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
    plugins: [createStrapiYogaPlugin(validationRules, formatError), ...userPlugins],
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
        'script-src': ["'self'", "'unsafe-inline'", 'unpkg.com'],
        'style-src': ["'self'", "'unsafe-inline'", 'unpkg.com'],
        'img-src': ["'self'", 'data:'],
      };
    },
  };
};

const provider = { init } satisfies Providers.GraphQL.Factory<
  Record<string, unknown>,
  GraphQLSchema,
  ValidationRule,
  unknown
>;

export default provider;
