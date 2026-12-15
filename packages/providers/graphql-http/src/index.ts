import { createHandler, type HandlerOptions } from 'graphql-http/lib/use/fetch';
import { GraphQLError, specifiedRules, type GraphQLSchema, type ValidationRule } from 'graphql';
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
  const httpOptions = (providerOptions ?? {}) as GraphQLHttpProviderOptions;

  const baseRules = [...specifiedRules, ...validationRules];
  const requestContextMap = new WeakMap<Request, Providers.GraphQL.Context>();

  const userValidationRules = httpOptions.validationRules;
  const userOnOperation = httpOptions.onOperation;
  const userContext = httpOptions.context;

  // Hoist createHandler() into init() once so fetch() does not allocate a new handler per request
  const handler = createHandler<Providers.GraphQL.Context>({
    ...httpOptions,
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
        return [...merged, ...extra];
      }
      if (Array.isArray(userValidationRules)) {
        return [...baseRules, ...userValidationRules];
      }
      return merged;
    },
    async onOperation(req, args, result) {
      let current = result;
      if (current.errors && current.errors.length > 0) {
        current = {
          ...current,
          errors: current.errors.map((err) => toGraphQLError(formatError(err.toJSON(), err))),
        };
      }
      if (userOnOperation) {
        const next = await userOnOperation(req, args, current);
        if (next) {
          return next;
        }
      }
      return current;
    },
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
