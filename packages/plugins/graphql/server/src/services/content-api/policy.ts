import { get } from 'lodash';
import { GraphQLFieldResolver, GraphQLResolveInfo } from 'graphql';
import { policy as policyUtils, errors } from '@strapi/utils';
import type { Core } from '@strapi/types';

const { PolicyError } = errors;

const createPoliciesMiddleware = (resolverConfig: any, { strapi }: { strapi: Core.Strapi }) => {
  const resolverPolicies = get(resolverConfig, 'policies', []);
  const policies = strapi.get('policies').resolve(resolverPolicies, {});

  return async (
    resolve: GraphQLFieldResolver<any, any>,
    parent: any,
    args: any,
    context: any,
    info: GraphQLResolveInfo
  ) => {
    // Create a graphql policy context
    const policyContext = createGraphQLPolicyContext(parent, args, context, info);

    // Run policies & throw an error if one of them fails
    for (const { handler, config } of policies) {
      const result = await handler(policyContext, config, { strapi });

      if (![true, undefined].includes(result)) {
        throw new PolicyError();
      }
    }

    return resolve(parent, args, context, info);
  };
};

const createGraphQLPolicyContext = (
  parent: any,
  args: any,
  context: any,
  info: GraphQLResolveInfo
) => {
  const policyContext = {
    get parent() {
      return parent;
    },

    get args() {
      return args;
    },

    get context() {
      return context;
    },

    get info() {
      return info;
    },

    get state() {
      return this.context.state;
    },

    get request() {
      return this.context.request;
    },

    get http() {
      return this.context.http ?? this.context.koaContext;
    },
  };

  return policyUtils.createPolicyContext('graphql', policyContext);
};

export { createPoliciesMiddleware };
