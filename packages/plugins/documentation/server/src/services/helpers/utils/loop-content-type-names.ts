import _ from 'lodash';
import { routesOf } from '@strapi/utils';
import type { Core } from '@strapi/types';

import type { Api, ApiInfo, RouteInfo } from '../../../types';

/**
 * The router that holds the routes of a content type: the content API router of a plugin, or the
 * router named after the content type in an api.
 *
 * The documentation bootstrap runs after Strapi registered the routes, so every router is built
 * (`Core.Router`). With strict types, loaded routers are typed for every phase (`Core.ModuleRouter`,
 * a factory included): they are asserted to their built type here.
 */
const getRouter = (api: Api, contentTypeName: string): Core.Router | undefined => {
  if (api.getter === 'plugin') {
    const pluginRoutes = strapi.plugin(api.name).routes;

    // A plugin that declares its routes as one array of routes has no content API router
    return Array.isArray(pluginRoutes)
      ? undefined
      : (pluginRoutes['content-api'] as Core.Router | undefined);
  }

  const router = strapi.api(api.name).routes[contentTypeName] as
    Core.Router | Core.Route[] | undefined;

  // Strapi serves an API router exported as an array of routes on the root router, without the
  // REST prefix and not as content API routes: it has no paths to document
  return Array.isArray(router) ? undefined : router;
};

/**
 * @description A reusable loop for building api endpoint paths and component schemas
 */
const loopContentTypeNames = (api: Api, callback: (info: ApiInfo) => any) => {
  let result = {};
  for (const contentTypeName of api.ctNames) {
    // Get the attributes found on the api's contentType
    const uid = `${api.getter}::${api.name}.${contentTypeName}`;

    const { attributes, info: contentTypeInfo, kind } = strapi.contentType(uid as any);

    // Get the router of the current api
    const router = getRouter(api, contentTypeName);

    // Continue to next iteration if the api has no router for this content type
    if (router === undefined) {
      continue;
    }

    // A router file may export an object without routes, e.g. `export default {}`
    const routeInfo: RouteInfo = { prefix: router.prefix, routes: routesOf(router) };

    // Uppercase the first letter of the api name
    const apiName = _.upperFirst(api.name);

    // Create a unique name if the api name and contentType name don't match
    const uniqueName =
      api.name === contentTypeName ? apiName : `${apiName} - ${_.upperFirst(contentTypeName)}`;

    const apiInfo = {
      ...api,
      uid,
      routeInfo,
      attributes,
      uniqueName,
      contentTypeInfo,
      kind,
    };

    result = {
      ...result,
      ...callback(apiInfo),
    };
  }

  return result;
};

export default loopContentTypeNames;
