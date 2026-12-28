import {
  ApolloServer,
  HeaderMap,
  type ApolloServerOptionsWithSchema,
  type ApolloServerPlugin,
  type HTTPGraphQLRequest,
} from '@apollo/server';
import { ApolloServerPluginLandingPageDisabled } from '@apollo/server/plugin/disabled';
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from '@apollo/server/plugin/landingPage/default';
import type { GraphQLSchema, ValidationRule } from 'graphql';
import type { Providers } from '@strapi/types';

type ApolloInitOptions = Providers.GraphQL.InitOptions<
  Record<string, unknown>,
  GraphQLSchema,
  ValidationRule,
  unknown
>;

export type ApolloProviderOptions = Partial<
  Omit<ApolloServerOptionsWithSchema<Providers.GraphQL.Context>, 'schema'>
>;

class MalformedJsonBodyError extends Error {
  constructor() {
    super('Invalid JSON body');
    this.name = 'MalformedJsonBodyError';
  }
}

const toHeaderMap = (headers: Headers): HeaderMap => {
  const map = new HeaderMap();
  headers.forEach((value, key) => {
    map.set(key, value);
  });
  return map;
};

const parseRequestBody = async (request: Request): Promise<unknown> => {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return undefined;
  }

  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  const text = await request.text();
  if (!text) {
    return undefined;
  }

  if (contentType.includes('application/json')) {
    try {
      return JSON.parse(text);
    } catch {
      throw new MalformedJsonBodyError();
    }
  }

  return text;
};

const init = async (options: ApolloInitOptions): Promise<Providers.GraphQL.Provider> => {
  const { schema, landingPage, validationRules, formatError, providerOptions } = options;
  const apolloOptions = (providerOptions ?? {}) as ApolloProviderOptions;

  const userPlugins = Array.isArray(apolloOptions.plugins) ? apolloOptions.plugins : [];
  const hasDisabledLandingPagePlugin = userPlugins.some(
    (plugin) =>
      (plugin as { __internal_plugin_id__?: string }).__internal_plugin_id__ ===
      'LandingPageDisabled'
  );

  const defaultPlugins: ApolloServerPlugin<Providers.GraphQL.Context>[] = [];
  if (!hasDisabledLandingPagePlugin) {
    const landingPagePlugin: ApolloServerPlugin<Providers.GraphQL.Context> = landingPage
      ? ApolloServerPluginLandingPageLocalDefault()
      : ApolloServerPluginLandingPageProductionDefault();
    // Suppress Apollo's own implicit default landing page so ours is the single implicit plugin;
    // any custom renderLandingPage plugin in providerOptions.plugins still overrides it cleanly.
    (
      landingPagePlugin as { __internal_installed_implicitly__?: boolean }
    ).__internal_installed_implicitly__ = true;
    defaultPlugins.push(ApolloServerPluginLandingPageDisabled(), landingPagePlugin);
  }

  const playgroundEnabled = landingPage && !hasDisabledLandingPagePlugin;
  const userValidationRules = Array.isArray(apolloOptions.validationRules)
    ? apolloOptions.validationRules
    : [];

  const userFormatError = apolloOptions.formatError;
  const chainedFormatError: typeof formatError = userFormatError
    ? (formatted, error) => formatError(userFormatError(formatted, error), error)
    : formatError;

  const server = new ApolloServer<Providers.GraphQL.Context>({
    cache: 'bounded',
    status400ForVariableCoercionErrors: true,
    ...apolloOptions,
    schema,
    formatError: chainedFormatError,
    validationRules: [...validationRules, ...userValidationRules],
    plugins: [...defaultPlugins, ...userPlugins],
  });

  await server.start();

  return {
    async fetch(request: Request, context: Providers.GraphQL.Context): Promise<Response> {
      let body: unknown;
      try {
        body = await parseRequestBody(request);
      } catch (err) {
        if (err instanceof MalformedJsonBodyError) {
          return new Response(JSON.stringify({ errors: [{ message: 'Invalid JSON body' }] }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw err;
      }

      const url = new URL(request.url);
      const httpGraphQLRequest: HTTPGraphQLRequest = {
        method: request.method.toUpperCase(),
        headers: toHeaderMap(request.headers),
        search: url.search,
        body,
      };

      const httpResponse = await server.executeHTTPGraphQLRequest({
        httpGraphQLRequest,
        context: async () => context,
      });

      const responseHeaders = new Headers();
      for (const [key, value] of httpResponse.headers) {
        responseHeaders.set(key, value);
      }

      const status = httpResponse.status ?? 200;

      if (httpResponse.body.kind === 'complete') {
        return new Response(httpResponse.body.string, {
          status,
          headers: responseHeaders,
        });
      }

      const encoder = new TextEncoder();
      const asyncIterable = httpResponse.body.asyncIterator;
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of asyncIterable) {
              controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
      });

      return new Response(stream, {
        status,
        headers: responseHeaders,
      });
    },

    isPlaygroundEnabled() {
      return playgroundEnabled;
    },

    getCspDirectives(): Record<string, string[]> {
      if (!playgroundEnabled) {
        return {};
      }
      return {
        'script-src': [
          "'self'",
          "'unsafe-inline'",
          'https://embeddable-sandbox.cdn.apollographql.com',
        ],
        'img-src': ['https://apollo-server-landing-page.cdn.apollographql.com'],
        'manifest-src': ["'self'", 'https://apollo-server-landing-page.cdn.apollographql.com'],
        'frame-src': ["'self'", 'https://sandbox.embed.apollographql.com'],
      };
    },

    async destroy() {
      await server.stop();
    },
  };
};

export const createProvider = (
  options: ApolloProviderOptions = {}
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
