import { get, property } from 'lodash';
import {
  GraphQLObjectType,
  GraphQLResolveInfo,
  GraphQLSchema,
  GraphQLFieldResolver,
} from 'graphql';
import { errors } from '@strapi/utils';
import type { Core } from '@strapi/types';

import { createPoliciesMiddleware } from './policy';

const { ForbiddenError } = errors;

const introspectionQueries = new Set([
  '__Schema',
  '__Type',
  '__Field',
  '__InputValue',
  '__EnumValue',
  '__Directive',
]);

type GraphQLMiddleware = (
  resolve: GraphQLFieldResolver<any, any>,
  parents: unknown,
  args: unknown,
  context: unknown,
  info: GraphQLResolveInfo
) => any;

/**
 * Instantiate a registered Strapi middleware and adapt its koa handler to the resolver middleware signature.
 * The handler receives the koa context, and its `next` resolves the rest of the chain.
 * If the handler does not call `next`, the field resolves to null.
 */
const createRegisteredMiddleware = (
  name: string,
  options: unknown,
  strapi: Core.Strapi
): GraphQLMiddleware => {
  const middlewareFactory: Core.MiddlewareFactory | undefined = strapi.middleware(name);

  if (middlewareFactory === undefined) {
    throw new Error(`Middleware ${name} not found.`);
  }

  const handler = middlewareFactory(options, { strapi });

  return async (resolve, parent, args, context, info) => {
    if (handler === undefined) {
      return resolve(parent, args, context, info);
    }

    const { koaContext } = context as { koaContext: Parameters<Core.MiddlewareHandler>[0] };
    let result: unknown = null;
    let isNextCalled = false;

    // Same guard as koa-compose for REST routes: the chain must not run twice
    await handler(koaContext, async () => {
      if (isNextCalled === true) {
        throw new Error('next() called multiple times');
      }

      isNextCalled = true;
      result = await resolve(parent, args, context, info);
    });

    return result;
  };
};

/**
 * Get & parse middlewares definitions from the resolver's config
 * @param {object} resolverConfig
 * @param {object} strapi
 * @return {function[]}
 */
const parseMiddlewares = (resolverConfig: any, strapi: Core.Strapi): GraphQLMiddleware[] => {
  const resolverMiddlewares = get(resolverConfig, 'middlewares', []);

  // TODO: [v4] to factorize with compose endpoints (routes)
  return resolverMiddlewares.map(
    (middleware: string | GraphQLMiddleware | { name: string; options?: unknown }) => {
      if (typeof middleware === 'function') {
        return middleware;
      }

      if (typeof middleware === 'string') {
        return createRegisteredMiddleware(middleware, {}, strapi);
      }

      if (typeof middleware === 'object') {
        const { name, options } = middleware;

        return createRegisteredMiddleware(name, options ?? {}, strapi);
      }

      throw new Error(
        `Invalid middleware type, expected (function,string,object), received ${typeof middleware}`
      );
    }
  );
};

/**
 * Wrap the schema's resolvers if they've been
 * customized using the GraphQL extension service
 * @param {object} options
 * @param {GraphQLSchema} options.schema
 * @param {object} options.strapi
 * @param {object} options.extension
 * @return {GraphQLSchema}
 */
const wrapResolvers = ({
  schema,
  strapi,
  extension = {},
}: {
  schema: GraphQLSchema;
  strapi: Core.Strapi;
  extension: any;
}) => {
  // Get all the registered resolvers configuration
  const { resolversConfig = {} } = extension;

  // Fields filters
  const isValidFieldName = (field: string) => !field.startsWith('__');

  const typeMap = schema.getTypeMap();

  Object.entries(typeMap).forEach(([type, definition]) => {
    const isGraphQLObjectType = definition instanceof GraphQLObjectType;
    const isIgnoredType = introspectionQueries.has(type);

    if (!isGraphQLObjectType || isIgnoredType) {
      return;
    }

    const fields = definition.getFields();
    const fieldsToProcess = Object.entries(fields).filter(([field]) => isValidFieldName(field));

    for (const [fieldName, fieldDefinition] of fieldsToProcess) {
      const defaultResolver = property(fieldName);

      const path = `${type}.${fieldName}`;
      const resolverConfig = get(resolversConfig, path, {});

      const { resolve: baseResolver = defaultResolver } = fieldDefinition;

      // Parse & initialize the middlewares
      const middlewares = parseMiddlewares(resolverConfig, strapi);

      // Generate the policy middleware
      const policyMiddleware = createPoliciesMiddleware(resolverConfig, { strapi });

      // Add the policyMiddleware at the end of the middlewares collection
      middlewares.push(policyMiddleware);

      // Bind every middleware to the next one
      const boundMiddlewares = middlewares.map((middleware, index, collection) => {
        return (parents: unknown, args: unknown, context: unknown, info: GraphQLResolveInfo) =>
          middleware(
            // Make sure the last middleware in the list calls the baseResolver
            index >= collection.length - 1 ? baseResolver : boundMiddlewares[index + 1],
            parents,
            args,
            context,
            info
          );
      });

      /**
       * GraphQL authorization flow
       * @param {object} context
       * @return {Promise<void>}
       */
      const authorize = async ({ context }: any) => {
        const authConfig = resolverConfig?.auth;
        const authContext = get(context, 'state.auth');

        const isValidType = ['Mutation', 'Query', 'Subscription'].includes(type);
        const hasConfig = authConfig != null;

        const isAuthDisabled = authConfig === false;

        if ((isValidType || hasConfig) && !isAuthDisabled) {
          try {
            await strapi.auth.verify(authContext, authConfig);
          } catch {
            throw new ForbiddenError();
          }
        }
      };

      /**
       * Base resolver wrapper that handles authorization, middlewares & policies
       * @return {Promise<any>}
       */
      fieldDefinition.resolve = async (parent, args, context, info) => {
        if (type === 'Query' && !parent && context && typeof context === 'object') {
          const gqlCtx = context as {
            rootQueryArgsByPath?: Map<string | number, Record<string, unknown>>;
          };
          if (!gqlCtx.rootQueryArgsByPath) {
            gqlCtx.rootQueryArgsByPath = new Map();
          }
          gqlCtx.rootQueryArgsByPath.set(info.path.key, {
            ...(args as Record<string, unknown>),
            _originField: info.fieldName,
          });
        }

        await authorize({ context });

        // Execute middlewares (including the policy middleware which will always be included)
        return boundMiddlewares[0]!(parent, args, context, info);
      };
    }
  });

  return schema;
};

export { wrapResolvers };
