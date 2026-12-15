import { createHandler, type HandlerOptions } from 'graphql-http/lib/use/fetch';
import { GraphQLError, type GraphQLSchema, type ValidationRule } from 'graphql';
import type { Providers } from '@strapi/types';

type GraphQLHttpInitOptions = Providers.GraphQL.InitOptions<
  Record<string, unknown>,
  GraphQLSchema,
  ValidationRule,
  unknown
>;

export type GraphQLHttpProviderOptions = Partial<
  Omit<HandlerOptions<Providers.GraphQL.Context>, 'schema'>
>;

const toGraphQLError = (formatted: Providers.GraphQL.FormattedError): GraphQLError => {
  if (formatted instanceof GraphQLError) {
    return formatted;
  }

  const next = new GraphQLError(formatted.message, {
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

const init = async (options: GraphQLHttpInitOptions): Promise<Providers.GraphQL.Provider> => {
  const { schema, validationRules, formatError, providerOptions } = options;
  const {
    validationRules: userValidationRules,
    onOperation: userOnOperation,
    context: userContext,
    formatError: userFormatError,
    ...restHttpOptions
  } = (providerOptions ?? {}) as GraphQLHttpProviderOptions;

  const requestContextMap = new WeakMap<Request, Providers.GraphQL.Context>();

  // Hoist createHandler() into init() once so fetch() does not allocate a new handler per request
  const handler = createHandler<Providers.GraphQL.Context>({
    ...restHttpOptions,
    schema,
    async context(req, params) {
      const baseContext = requestContextMap.get(req.raw) ?? { state: {} };
      if (typeof userContext === 'function') {
        const extra = await userContext(req, params);
        return { ...baseContext, ...extra };
      }
      if (userContext && typeof userContext === 'object') {
        return { ...baseContext, ...userContext };
      }
      return baseContext;
    },
    async validationRules(req, args, defaultRules) {
      const merged = [...defaultRules, ...validationRules];
      if (typeof userValidationRules === 'function') {
        const extra = await userValidationRules(req, args, merged);
        const ruleSet = new Set<ValidationRule>(extra);
        for (const rule of validationRules) {
          ruleSet.add(rule);
        }
        return Array.from(ruleSet);
      }
      if (Array.isArray(userValidationRules)) {
        return Array.from(new Set<ValidationRule>([...merged, ...userValidationRules]));
      }
      return merged;
    },
    formatError(err) {
      const preFormatted = userFormatError ? userFormatError(err) : err;
      const gqlErr =
        preFormatted instanceof GraphQLError
          ? preFormatted
          : new GraphQLError(preFormatted.message, {
              originalError: preFormatted,
            });
      return toGraphQLError(formatError(gqlErr.toJSON(), gqlErr));
    },
    ...(userOnOperation ? { onOperation: userOnOperation } : {}),
  });

  return {
    async fetch(request: Request, context: Providers.GraphQL.Context): Promise<Response> {
      requestContextMap.set(request, context);
      try {
        return await handler(request);
      } finally {
        requestContextMap.delete(request);
      }
    },

    isPlaygroundEnabled() {
      // graphql-http is strictly GraphQL-over-HTTP with no built-in playground/GUI
      return false;
    },

    getCspDirectives() {
      return {};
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
