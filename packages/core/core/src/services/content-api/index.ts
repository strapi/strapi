import {
  sanitize,
  validate,
  routesOf,
  sanitizeRoutesMapForSerialization,
  ALLOWED_QUERY_PARAM_KEYS,
  RESERVED_INPUT_PARAM_KEYS,
} from '@strapi/utils';
import * as z from 'zod/v4';

import type { Core, Modules, UID } from '@strapi/types';

import { inspectZodSchema, isZodType } from '../../utils/zod';
import { warnLateRegistration } from '../../utils/late-registration';
import { areRoutesRegistered } from '../server/routes-registration';
import { warnAboutRoutesAddedAfterRouting } from '../server/late-routes';

import instantiatePermissionsUtilities from './permissions';

const transformRoutePrefixFor = (pluginName: string) => (route: Core.Route) => {
  const prefix = route.config && route.config.prefix;
  const path = prefix !== undefined ? `${prefix}${route.path}` : `/${pluginName}${route.path}`;

  return {
    ...route,
    path,
  };
};

// A route without `info` was added to its router after the routes were registered: Strapi never
// serves it, so the routes map does not list it.
const filterContentAPI = (route: Core.RouteInput): route is Core.Route =>
  route.info?.type === 'content-api';

/**
 * Runtime check for addQueryParams: we only allow scalar or array-of-scalar schemas (no nested objects).
 * We keep this in addition to the ZodQueryParamSchema type because: (1) TypeScript can be bypassed (JS,
 * any, or schema from another Zod instance); (2) it gives a clear, immediate error at registration
 * time instead of a later failure in validate/sanitize.
 */
const ALLOWED_QUERY_SCHEMA_TYPES = new Set(['string', 'number', 'boolean', 'enum']);

const formatZodSchemaName = (type: string): string => {
  if (type.length === 0) {
    return '';
  }

  return `Zod${type
    .split('_')
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join('')}`;
};

function assertQueryParamSchema(schema: unknown, param: string): void {
  if (!isZodType(schema)) {
    const name =
      typeof schema === 'object' && schema !== null
        ? ((schema as { constructor?: { name?: string } }).constructor?.name ?? 'Object')
        : typeof schema;
    throw new Error(
      `contentAPI.addQueryParams: param "${param}" schema must be a scalar (string, number, boolean, enum) or array of scalars; got ${name}. Use addInputParams for nested objects.`
    );
  }

  const inspection = inspectZodSchema(schema);

  if (inspection.type === 'optional' || inspection.type === 'default') {
    assertQueryParamSchema(inspection.innerType, param);
    return;
  }

  if (inspection.type === 'array') {
    assertQueryParamSchema(inspection.element, param);
    return;
  }

  if (!ALLOWED_QUERY_SCHEMA_TYPES.has(inspection.type)) {
    throw new Error(
      `contentAPI.addQueryParams: param "${param}" schema must be a scalar (string, number, boolean, enum) or array of scalars; got ${formatZodSchemaName(inspection.type)}. Use addInputParams for nested objects.`
    );
  }
}

function resolveSchema<T>(schemaOrFactory: T | ((zInstance: typeof z) => T)): T {
  if (typeof schemaOrFactory === 'function') {
    return (schemaOrFactory as (zInstance: typeof z) => T)(z);
  }
  return schemaOrFactory;
}

const mergeOneQueryParamIntoRoute = (
  route: Core.Route,
  param: string,
  schema: z.ZodType,
  matchRoute?: (route: Core.Route) => boolean
): void => {
  if (matchRoute && !matchRoute(route)) return;
  const query = { ...route.request?.query };
  if (param in query) {
    throw new Error(
      `contentAPI.addQueryParams: param "${param}" already exists on route ${route.method} ${route.path}`
    );
  }
  route.request = { ...route.request, query: { ...query, [param]: schema } };
};

/**
 * Whether an input param can be added to a JSON body schema without changing what the body accepts:
 * an object that accepts unknown keys. A strict object, a union, an array or an optional object
 * cannot take a new key.
 */
const acceptsExtraKeys = (schema: z.core.$ZodType): schema is z.core.$ZodObject => {
  const def = schema._zod.def as { type: string; catchall?: z.core.$ZodType };

  return def.type === 'object' && def.catchall?._zod.def.type !== 'never';
};

/**
 * Adds an input param to the `application/json` body schema of a route, to document it and to let
 * the content API validate and sanitize it. A route that declares no body media type gets a JSON
 * body. A body that declares other media types only, or whose JSON schema cannot take a new key (see
 * `acceptsExtraKeys`), is kept as declared: the param is not added to it.
 */
const mergeOneInputParamIntoRoute = (
  route: Core.Route,
  param: string,
  schema: z.ZodType,
  matchRoute?: (route: Core.Route) => boolean
): void => {
  if (matchRoute && !matchRoute(route)) return;
  const jsonKey = 'application/json';
  const body = route.request?.body ?? {};

  if (Object.keys(body).length === 0) {
    route.request = { ...route.request, body: { [jsonKey]: z.object({ [param]: schema }) } };
    return;
  }

  const existing = body[jsonKey];

  if (existing === undefined || acceptsExtraKeys(existing) === false) {
    return;
  }

  if (param in existing._zod.def.shape) {
    throw new Error(
      `contentAPI.addInputParams: param "${param}" already exists on route ${route.method} ${route.path}`
    );
  }

  // Keeps the refinements, the unknown-key handling and the zod class of the declared object.
  route.request = {
    ...route.request,
    body: { ...body, [jsonKey]: z.core.util.safeExtend(existing, { [param]: schema }) },
  };
};

/**
 * Development only: warns once per param about a param added after the routes were registered.
 * `server.initRouting()` merges the extra params into the routes once (`applyExtraParamsToRoutes`),
 * so no route gets a param added afterwards.
 */
const warnIfParamAddedAfterRouting = (
  strapi: Core.Strapi,
  kind: 'query' | 'input',
  param: string
): void => {
  if (areRoutesRegistered(strapi) === false) {
    return;
  }

  const { label, method, effect } =
    kind === 'query'
      ? {
          label: 'Query',
          method: 'addQueryParams',
          effect:
            'Strapi adds it to no route, so requests treat it as an unknown key (with api.rest.strictParams, a 400 "Invalid key")',
        }
      : {
          label: 'Input',
          method: 'addInputParams',
          effect: 'Strapi adds it to no route, so requests that send it get a 400 "Invalid key"',
        };

  warnLateRegistration(strapi, {
    surface: `content-api-${kind}-params`,
    key: param,
    subject: `${label} param "${param}" (contentAPI.${method})`,
    closedBy:
      'Strapi registered the routes (server.initRouting(), in the bootstrap phase, before the bootstrap functions of plugins and APIs)',
    effect,
    registerIn: 'from a register function',
  });
};

/** Stored options with schema always resolved (never a function). */
type ResolvedQueryParamEntry = {
  param: string;
  schema: z.ZodType;
  matchRoute?: (route: Core.Route) => boolean;
};
type ResolvedInputParamEntry = {
  param: string;
  schema: z.ZodType;
  matchRoute?: (route: Core.Route) => boolean;
};

/**
 * Create a content API container that holds logic, tools and utils. (eg: permissions, ...)
 */
const createContentAPI = (strapi: Core.Strapi) => {
  const extraQueryParams: ResolvedQueryParamEntry[] = [];
  const extraInputParams: ResolvedInputParamEntry[] = [];

  const addQueryParam = (options: Modules.ContentAPI.QueryParamEntry & { param: string }) => {
    const { param, schema: schemaOrFactory, matchRoute } = options;
    const schema = resolveSchema(schemaOrFactory);
    assertQueryParamSchema(schema, param);
    if ((ALLOWED_QUERY_PARAM_KEYS as readonly string[]).includes(param)) {
      throw new Error(
        `contentAPI.addQueryParams: param "${param}" is reserved by Strapi; use a different name`
      );
    }
    if (extraQueryParams.some((o) => o.param === param)) {
      throw new Error(`contentAPI.addQueryParams: param "${param}" has already been added`);
    }
    extraQueryParams.push({ param, schema, matchRoute });
    warnIfParamAddedAfterRouting(strapi, 'query', param);
    // Params are merged into routes when initRouting() runs (applyExtraParamsToRoutes).
    // We do not merge here: at register() time routes may not exist yet (lazy creation), and
    // merging here would cause double-merge when initRouting runs and 400 "invalid param" or
    // "param already exists" errors.
  };

  const addInputParam = (options: Modules.ContentAPI.InputParamEntry & { param: string }) => {
    const { param, schema: schemaOrFactory, matchRoute } = options;
    const schema = resolveSchema(schemaOrFactory);
    if ((RESERVED_INPUT_PARAM_KEYS as readonly string[]).includes(param)) {
      throw new Error(
        `contentAPI.addInputParams: param "${param}" is reserved by Strapi; use a different name`
      );
    }
    if (extraInputParams.some((o) => o.param === param)) {
      throw new Error(`contentAPI.addInputParams: param "${param}" has already been added`);
    }
    extraInputParams.push({ param, schema, matchRoute });
    warnIfParamAddedAfterRouting(strapi, 'input', param);
    // Params are merged into routes when initRouting() runs (applyExtraParamsToRoutes).
  };

  /**
   * Register extra query params. Keys = param names; values = { schema, matchRoute? }.
   * Schemas must be Zod scalar or array-of-scalars (enforced at runtime via assertQueryParamSchema).
   */
  const addQueryParams = (options: Modules.ContentAPI.AddQueryParamsOptions) => {
    Object.entries(options).forEach(([param, rest]) => addQueryParam({ param, ...rest }));
  };

  /**
   * Register extra input params (root-level body.data). Keys = param names; values = { schema, matchRoute? }.
   * Any Zod type allowed; enforced at registration time. See `mergeOneInputParamIntoRoute` for the
   * routes whose body gets the param.
   */
  const addInputParams = (options: Modules.ContentAPI.AddInputParamsOptions) => {
    Object.entries(options).forEach(([param, rest]) => addInputParam({ param, ...rest }));
  };

  /** Merge all registered extra params into the given routes (mutates in place). Called at route registration. Throws if a param key already exists. */
  const applyExtraParamsToRoutes = (routes: Core.Route[]): void => {
    routes.forEach((route) => {
      for (const { param, schema, matchRoute } of extraQueryParams) {
        mergeOneQueryParamIntoRoute(route, param, schema, matchRoute);
      }
      for (const { param, schema, matchRoute } of extraInputParams) {
        mergeOneInputParamIntoRoute(route, param, schema, matchRoute);
      }
    });
  };

  const getRoutesMap = async () => {
    // Before the routes are registered, routers may still be factories and routes have no `info`:
    // the map would be incomplete.
    if (areRoutesRegistered(strapi) === false) {
      throw new Error(
        'contentAPI.getRoutesMap() called before routes are registered. Strapi registers them in the bootstrap phase, before the bootstrap function of plugins and APIs: call it from a bootstrap function or later.'
      );
    }

    // The routes it skips below, added after the routes were registered
    warnAboutRoutesAddedAfterRouting(strapi);

    const routesMap: Record<string, Core.Route[]> = {};

    for (const [apiName, api] of Object.entries(strapi.apis)) {
      const routes = Object.values(api.routes).flatMap(routesOf).filter(filterContentAPI);

      if (routes.length === 0) {
        continue;
      }

      const apiPrefix = strapi.config.get('api.rest.prefix');
      routesMap[`api::${apiName}`] = routes.map((route) => ({
        ...route,
        path: `${apiPrefix}${route.path}`,
      }));
    }

    for (const [pluginName, plugin] of Object.entries(strapi.plugins)) {
      const transformPrefix = transformRoutePrefixFor(pluginName);

      const pluginRoutes = Array.isArray(plugin.routes)
        ? plugin.routes
        : Object.values(plugin.routes).flatMap(routesOf);

      const routes = pluginRoutes.map(transformPrefix).filter(filterContentAPI);

      if (routes.length === 0) {
        continue;
      }

      const apiPrefix = strapi.config.get('api.rest.prefix');
      routesMap[`plugin::${pluginName}`] = routes.map((route) => ({
        ...route,
        path: `${apiPrefix}${route.path}`,
      }));
    }

    return sanitizeRoutesMapForSerialization(routesMap);
  };

  const sanitizer = sanitize.createAPISanitizers({
    getModel(uid: string) {
      return strapi.getModel(uid as UID.Schema);
    },
    get sanitizers() {
      return {
        input: strapi.sanitizers.get('content-api.input'),
        output: strapi.sanitizers.get('content-api.output'),
      };
    },
  });

  const validator = validate.createAPIValidators({
    getModel(uid: string) {
      return strapi.getModel(uid as UID.Schema);
    },
    get validators() {
      return {
        input: strapi.validators.get('content-api.input'),
      };
    },
  });

  return {
    permissions: instantiatePermissionsUtilities(strapi),
    getRoutesMap,
    sanitize: sanitizer,
    validate: validator,
    addQueryParams,
    addInputParams,
    applyExtraParamsToRoutes,
  };
};

export default createContentAPI;
