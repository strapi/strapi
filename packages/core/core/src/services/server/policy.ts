import { policy as policyUtils, errors } from '@strapi/utils';
import type { Core } from '@strapi/types';

const createPolicicesMiddleware = (route: Core.Route, strapi: Core.Strapi) => {
  const policiesConfig = route?.config?.policies ?? [];
  const resolvedPolicies = strapi.get('policies').resolve(policiesConfig, route.info);

  const policiesMiddleware: Core.MiddlewareHandler = async (ctx, next) => {
    // `createPolicyContext` copies the Koa context but types the copy as an `object`
    const context = policyUtils.createPolicyContext('koa', ctx) as Core.PolicyContext;

    for (const { handler, config } of resolvedPolicies) {
      const result = await handler(context, config, { strapi });

      // A policy passes when it returns `true` or nothing
      if (!([true, undefined] as unknown[]).includes(result)) {
        throw new errors.PolicyError();
      }
    }

    await next();
  };

  return policiesMiddleware;
};

export { createPolicicesMiddleware };
