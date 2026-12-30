import { castArray, property } from 'lodash';
import type { Core, UID } from '@strapi/types';
import {
  contentTypes as contentTypesUtils,
  errors,
  restrictsEntries,
  withDeny,
} from '@strapi/utils';
import Router from '@koa/router';

import compose from 'koa-compose';
import { resolveRouteMiddlewares } from './middleware';
import { createPolicicesMiddleware } from './policy';
import { isCoreWriteAction } from '../../core-api/controller';

const getMethod = (route: Core.Route) => {
  return route.method.toLowerCase().trim() as Lowercase<Core.Route['method']>;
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
    const { auth, route } = ctx.state;

    const authService = strapi.get('auth');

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
    return strapi.get('auth').authenticate(ctx, next);
  };

/**
 * A route path with an `:id` param, as the core `update` and `delete` routes of a collection type
 * have: `:id` followed by anything that can't be part of a param name (`/`, `(`, `.`, `?`, the end)
 */
const ID_PARAM = /:id(?![A-Za-z0-9_])/;

/**
 * The check of the stored entry before an `update` or `delete` of a Content API route runs, for end
 * users (callers whose ability is subject-aware; nothing, and no query, for the others). The
 * Document Service's `update` and `delete` ignore the caller's conditions, so a controller that
 * writes through it would write any entry whose id is sent: this check refuses (404) an entry the
 * conditions don't match, whatever the handler does after. It runs right before the handler, after
 * the policies and the route's middlewares, which may rewrite `ctx.params.id`.
 *
 * It is for the routes whose handler is `<uid>.update` or `<uid>.delete` of an `api::` content type
 * (a collection type's only when the route has an `id` param), in the full form or the short one a
 * route under `src/api` can use (`note.update`, resolved by the api the route belongs to). It is
 * left out when the route sets `config.entryCheck` to `false`, or when the handler is the core
 * controller's own action, which checks the entry itself.
 *
 * It does nothing for a caller whose permission has no condition on the action: there is no entry to
 * match, so no query is made. A caller that is denied is still refused. A single type's document is
 * the one of the type: with none yet an update goes ahead (it creates it) and, for a caller with a
 * condition, a delete is a 404.
 */
const createEntryCheckMiddleware = (
  strapi: Core.Strapi,
  route: Core.Route,
  action: unknown
): Core.MiddlewareHandler | undefined => {
  const { handler, info, config } = route;

  if (info?.type !== 'content-api' || config?.entryCheck === false || typeof handler !== 'string') {
    return undefined;
  }

  const { controllerName, actionName } = extractHandlerParts(handler.trim());
  const uid = controllerUidOf(controllerName, info);

  if ((actionName !== 'update' && actionName !== 'delete') || !uid.startsWith('api::')) {
    return undefined;
  }

  const contentType = strapi.contentType(uid as UID.ContentType);

  if (contentType?.uid !== uid || isCoreWriteAction(action)) {
    return undefined;
  }

  const isSingle = contentTypesUtils.isSingleType(contentType);

  if (!isSingle && !ID_PARAM.test(getPath(route))) {
    return undefined;
  }

  return async (ctx, next) => {
    const { auth } = ctx.state;
    const { permissions } = strapi.contentAPI;

    if (!permissions.isSubjectAware(auth)) {
      return next();
    }

    // A permission with no condition has no entry to match; a denied caller still goes to the check
    const filters = withDeny(
      permissions.checker.filtersFor(auth, actionName, uid as UID.ContentType)
    );

    if (!restrictsEntries(filters)) {
      return next();
    }

    let documentId: unknown = ctx.params?.id;

    if (isSingle) {
      const existing = await strapi.db.query(uid as UID.ContentType).findOne({
        select: ['documentId'],
      });

      documentId = existing?.documentId || undefined;

      if (!documentId) {
        // Nothing to check: an update creates the document, and a delete of none is a 404, as a
        // refused one is
        if (actionName === 'delete') {
          throw new errors.NotFoundError('Not Found');
        }

        return next();
      }
    }

    await permissions.assertEntry(auth, actionName, uid as UID.ContentType, documentId as string, {
      locale: ctx.query?.locale as string | string[] | undefined,
    });

    return next();
  };
};

const returnBodyMiddleware: Core.MiddlewareHandler = async (ctx, next) => {
  const values = await next();

  if (ctx.body == null && values != null) {
    ctx.body = values;
  }
};

export default (strapi: Core.Strapi) => {
  const authenticate = createAuthenticateMiddleware(strapi);
  const authorize = createAuthorizeMiddleware(strapi);

  return (route: Core.Route, { router }: { router: Router }) => {
    try {
      const method = getMethod(route);
      const path = getPath(route);

      const middlewares = resolveRouteMiddlewares(route, strapi);

      const action = getAction(route, strapi);
      const entryCheck = createEntryCheckMiddleware(
        strapi,
        route,
        getRouteHandlerFunction(route, strapi)
      );

      const routeHandler = compose([
        createRouteInfoMiddleware(route),
        authenticate,
        authorize,
        createPolicicesMiddleware(route, strapi),
        ...middlewares,
        returnBodyMiddleware,
        ...(entryCheck ? [entryCheck] : []),
        ...castArray(action),
      ]);

      router[method](path, routeHandler);
    } catch (error) {
      if (error instanceof Error) {
        error.message = `Error creating endpoint ${route.method} ${route.path}: ${error.message}`;
      }

      throw error;
    }
  };
};

/**
 * The uid a route's controller name stands for. A route under `src/api` may name its controller by
 * the short form (`note` in `note.update`), which is the controller `api::<apiName>.note`: the same
 * one `getController` looks up. A name with `::` is already a uid.
 */
const controllerUidOf = (name: string, { pluginName, apiName }: Core.RouteInfo = {} as never) =>
  !name.includes('::') && !pluginName && apiName ? `api::${apiName}.${name}` : name;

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

/** The controller's action function a string handler names, before it is bound */
const getRouteHandlerFunction = (route: Core.Route, strapi: Core.Strapi) => {
  const { handler, info } = route;

  if (typeof handler !== 'string') {
    return undefined;
  }

  const { controllerName, actionName } = extractHandlerParts(handler.trim());

  return getController(controllerName, info ?? {}, strapi)?.[actionName];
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
