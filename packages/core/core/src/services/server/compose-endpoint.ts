import { castArray, property } from 'lodash';
import type { Core, Modules, UID } from '@strapi/types';
import { errors } from '@strapi/utils';
import compose from 'koa-compose';

import { resolveRouteMiddlewares } from './middleware';
import { createPolicicesMiddleware } from './policy';
import {
  FETCH_HANDLER_SYMBOL,
  applyWebResponseToContext,
  isFetchHandler,
  wrapMiddlewareForWebResponse,
} from './http-context';
import type { RouteRegistry } from './route-registry';

const getMethod = (route: Core.Route): Modules.Http.HttpMethod => {
  return route.method.toUpperCase().trim() as Modules.Http.HttpMethod;
};

const getPath = (route: Core.Route) => route.path.trim();

const createRouteInfoMiddleware =
  (routeInfo: Core.Route): Core.MiddlewareHandler =>
  (ctx, next) => {
    const route = {
      ...routeInfo,
      config: routeInfo.config || {},
    };

    ctx.state.route = route;
    return next();
  };

const getAuthConfig = property('config.auth');

const createAuthorizeMiddleware =
  (strapi: Core.Strapi): Core.MiddlewareHandler =>
  async (ctx, next) => {
    const authService = strapi.get?.('auth');
    if (!authService) {
      return next();
    }

    const { auth, route } = ctx.state;

    try {
      await authService.verify(auth, getAuthConfig(route));

      return await next();
    } catch (error) {
      if (error instanceof errors.UnauthorizedError) {
        return ctx.unauthorized();
      }

      if (error instanceof errors.ForbiddenError) {
        // allow PolicyError as an exception to throw a publicly visible message in the API
        if (error instanceof errors.PolicyError) {
          throw error;
        }
        return ctx.forbidden();
      }

      throw error;
    }
  };

const createAuthenticateMiddleware =
  (strapi: Core.Strapi): Core.MiddlewareHandler =>
  async (ctx, next) => {
    const authService = strapi.get?.('auth');
    if (!authService) {
      return next();
    }

    return authService.authenticate(ctx, next);
  };

const returnBodyMiddleware: Core.MiddlewareHandler = async (ctx, next) => {
  const values = await next();

  if (values instanceof Response) {
    await applyWebResponseToContext(ctx, values);
    return;
  }

  if (ctx.body == null && values != null) {
    ctx.body = values;
  }
};

export interface ComposeEndpointTarget {
  registry: RouteRegistry;
  prefix?: string;
}

export default (strapi: Core.Strapi) => {
  const authenticate = createAuthenticateMiddleware(strapi);
  const authorize = createAuthorizeMiddleware(strapi);

  const compileHandler = (route: Core.Route): Modules.Http.HttpMiddleware => {
    const middlewares = resolveRouteMiddlewares(route, strapi).map((mw) =>
      wrapMiddlewareForWebResponse(mw)
    );

    const action = getAction(route, strapi);
    const actionHandlers = castArray(action);

    if (actionHandlers.some(isFetchHandler) && route.config?.rawBody === undefined) {
      route.config = {
        ...route.config,
        rawBody: true,
      };
    }

    const adaptedHandlers = actionHandlers.map((fn) => {
      if (isFetchHandler(fn)) {
        const fetchFn = fn[FETCH_HANDLER_SYMBOL];
        const adapted: Core.MiddlewareHandler = async (ctx) => {
          const request = ctx.toWebRequest();
          const response = await fetchFn(request, {
            strapi,
            state: ctx.state,
            params: ctx.params ?? {},
            ctx,
          });
          await applyWebResponseToContext(ctx, response);
        };
        return adapted;
      }

      return wrapMiddlewareForWebResponse(fn);
    });

    return compose([
      createRouteInfoMiddleware(route),
      authenticate,
      authorize,
      createPolicicesMiddleware(route, strapi),
      ...middlewares,
      returnBodyMiddleware,
      ...adaptedHandlers,
    ] as any) as unknown as Modules.Http.HttpMiddleware;
  };

  const composeEndpoint = (route: Core.Route, { registry, prefix }: ComposeEndpointTarget) => {
    try {
      const method = getMethod(route);
      const path = getPath(route);
      const handler = compileHandler(route);

      registry.add({
        method,
        path,
        prefix,
        info: route.info,
        route,
        handler,
      });
    } catch (error) {
      if (error instanceof Error) {
        error.message = `Error creating endpoint ${route.method} ${route.path}: ${error.message}`;
      }

      throw error;
    }
  };

  return Object.assign(composeEndpoint, { compileHandler });
};

const getController = (
  name: string,
  { pluginName, apiName }: Core.RouteInfo,
  strapi: Core.Strapi
) => {
  let ctrl: Core.Controller | undefined;

  if (pluginName) {
    if (pluginName === 'admin') {
      ctrl = strapi.controller(`admin::${name}`);
    } else {
      ctrl = strapi.plugin(pluginName).controller(name);
    }
  } else if (apiName) {
    ctrl = strapi.controller(`api::${apiName}.${name}`);
  }

  if (!ctrl) {
    return strapi.controller(name as UID.Controller);
  }

  return ctrl;
};

const extractHandlerParts = (name: string) => {
  const controllerName = name.slice(0, name.lastIndexOf('.'));
  const actionName = name.slice(name.lastIndexOf('.') + 1);

  return { controllerName, actionName };
};

const getAction = (route: Core.Route, strapi: Core.Strapi) => {
  const { handler, info } = route;
  const { pluginName, apiName, type } = info ?? {};

  if (Array.isArray(handler) || typeof handler === 'function') {
    return handler;
  }

  const { controllerName, actionName } = extractHandlerParts(handler.trim());

  const controller = getController(controllerName, { pluginName, apiName, type }, strapi);

  if (typeof controller[actionName] !== 'function') {
    throw new Error(`Handler not found "${handler}"`);
  }

  if (Symbol.for('__type__') in controller[actionName]) {
    (controller[actionName] as any)[Symbol.for('__type__')].push(type);
  } else {
    (controller[actionName] as any)[Symbol.for('__type__')] = [type];
  }

  return controller[actionName].bind(controller);
};
