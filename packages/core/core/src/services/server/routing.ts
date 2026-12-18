import { has } from 'lodash';
import { yup } from '@strapi/utils';
import type { Core, Modules } from '@strapi/types';

import createEndpointComposer from './compose-endpoint';
import { joinRoutePath, type RouteRegistry, type RouteRegistryEntryInput } from './route-registry';

const policyOrMiddlewareSchema = yup.lazy((value) => {
  if (typeof value === 'string') {
    return yup.string().required();
  }

  if (typeof value === 'function') {
    return yup.mixed().isFunction();
  }

  return yup.object({
    name: yup.string().required(),
    options: yup.object().notRequired(), // any options
  });
});

const routeSchema = yup.object({
  method: yup
    .string()
    .oneOf(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'ALL'])
    .required(),
  path: yup.string().required(),
  handler: yup.lazy((value) => {
    if (typeof value === 'string') {
      return yup.string().required();
    }

    if (Array.isArray(value)) {
      return yup.array().required();
    }

    return yup.mixed().isFunction().required();
  }),
  request: yup
    .object({
      params: yup.object().notRequired(),
      query: yup.object().notRequired(),
      body: yup.object().notRequired(),
    })
    .notRequired(),
  response: yup.object().notRequired(),
  responseStatus: yup.number().integer().min(100).max(599).notRequired(),
  config: yup
    .object({
      prefix: yup.string().notRequired(),
      rawBody: yup.boolean().notRequired(),
      auth: yup.lazy((value) => {
        if (value === false) {
          return yup.boolean().required();
        }

        return yup.object({
          scope: yup.array().of(yup.string()).required(),
        });
      }),
      policies: yup
        .array()
        // FIXME: fixed in yup v1
        .of(policyOrMiddlewareSchema as any)
        .notRequired(),
      middlewares: yup
        .array()
        // FIXME: fixed in yup v1
        .of(policyOrMiddlewareSchema as any)
        .notRequired(),
    })
    .notRequired(),
});

const validateRouteConfig = (routeConfig: Core.RouteInput) => {
  try {
    return routeSchema.validateSync(routeConfig, {
      strict: true,
      abortEarly: false,
      stripUnknown: true,
    });
  } catch (error) {
    if (error instanceof yup.ValidationError) {
      throw new Error(`Invalid route config ${error.message}`);
    }
  }
};

const combinePrefixes = (
  first: string | undefined,
  second: string | undefined
): string | undefined => {
  const hasFirst = Boolean(first && first.trim());
  const hasSecond = Boolean(second && second.trim());

  if (!hasFirst && !hasSecond) {
    return undefined;
  }
  if (!hasFirst) {
    return second!.trim();
  }
  if (!hasSecond) {
    return first!.trim();
  }
  return joinRoutePath(first, second!);
};

const createRouteManager = (strapi: Core.Strapi, opts: { type?: string; prefix?: string } = {}) => {
  const { type, prefix: apiPrefix } = opts;

  const composeEndpoint = createEndpointComposer(strapi);

  const resolveEffectivePrefix = (route: Core.RouteInput, routerPrefix?: string) => {
    // A route with an explicit `config.prefix` overrides the router prefix (e.g. `prefix: ''` skips it)
    const routeOrRouterPrefix = has(route.config, 'prefix') ? route.config?.prefix : routerPrefix;

    return combinePrefixes(apiPrefix, routeOrRouterPrefix);
  };

  const prepareRoute = (route: Core.RouteInput): Core.Route => {
    validateRouteConfig(route);

    // NOTE: the router type is used to tag controller actions and for authentication / authorization so we need to pass this info down to the route level
    return Object.assign(route, {
      info: {
        ...route.info,
        type: route.info?.type ?? type ?? 'api',
      },
    }) as Core.Route;
  };

  const createRoute = (route: Core.RouteInput, registry: RouteRegistry, routerPrefix?: string) => {
    const routeWithInfo = prepareRoute(route);
    const effectivePrefix = resolveEffectivePrefix(routeWithInfo, routerPrefix);

    composeEndpoint(routeWithInfo, { registry, prefix: effectivePrefix });
  };

  const compileRoute = (route: Core.RouteInput, routerPrefix?: string): RouteRegistryEntryInput => {
    const routeWithInfo = prepareRoute(route);
    const effectivePrefix = resolveEffectivePrefix(routeWithInfo, routerPrefix);

    try {
      const handler = composeEndpoint.compileHandler(routeWithInfo);
      return {
        method: routeWithInfo.method.toUpperCase().trim() as Modules.Http.HttpMethod,
        path: routeWithInfo.path.trim(),
        prefix: effectivePrefix,
        info: routeWithInfo.info,
        route: routeWithInfo,
        handler,
      };
    } catch (error) {
      if (error instanceof Error) {
        error.message = `Error creating endpoint ${routeWithInfo.method} ${routeWithInfo.path}: ${error.message}`;
      }
      throw error;
    }
  };

  const addRoutes = (routes: Core.Router | Core.RouteInput[], registry: RouteRegistry) => {
    if (Array.isArray(routes)) {
      routes.forEach((route) => createRoute(route, registry));
    } else if (routes.routes) {
      routes.routes.forEach((route) => {
        createRoute(route, registry, routes.prefix);
      });
    }
  };

  return {
    addRoutes,
    compileRoute,
  };
};

export { validateRouteConfig, createRouteManager };
