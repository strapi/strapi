import type { Modules } from '@strapi/types';

type HttpMethod = Modules.Http.HttpMethod;
type HttpMiddleware = Modules.Http.HttpMiddleware;
type HttpMiddlewareRegistration = Modules.Http.HttpMiddlewareRegistration;
type HttpRouteDefinition = Modules.Http.HttpRouteDefinition;
type RouteDescriptor = Modules.Http.RouteDescriptor;

const VALID_METHODS = new Set<HttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'ALL',
]);

// Strapi-owned stable path-segment subset:
// - static segments (e.g. `articles`, `_health`, `v1.0`)
// - named params (`:id`, `:user_id`)
// - optional named params (`:uid?`)
// - trailing catch-all wildcard (`*`)
const STATIC_SEGMENT_RE = /^[A-Za-z0-9._~-]+$/;
const PARAM_SEGMENT_RE = /^:[A-Za-z_][A-Za-z0-9_]*\??$/;

export const normalizeRoutePath = (rawPath: string): string => {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }

  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const collapsed = withLeadingSlash.replace(/\/{2,}/g, '/');
  return collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed;
};

export const joinRoutePath = (prefix: string | undefined, path: string): string => {
  const normalizedPath = normalizeRoutePath(path);
  if (!prefix) {
    return normalizedPath;
  }

  const normalizedPrefix = normalizeRoutePath(prefix);
  if (normalizedPrefix === '/') {
    return normalizedPath;
  }
  if (normalizedPath === '/') {
    return normalizedPrefix;
  }
  return `${normalizedPrefix}${normalizedPath}`;
};

/**
 * Validates that a route path conforms to Strapi's framework-agnostic path syntax.
 * Rejects router-specific regexes (such as `path-to-regexp` inline patterns) so Strapi can
 * swap its internal router matcher without breaking user or plugin routes.
 */
export const validateStrapiRoutePath = (rawPath: string): string => {
  const normalized = normalizeRoutePath(rawPath);
  if (normalized === '/') {
    return normalized;
  }

  const segments = normalized.slice(1).split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];

    if (segment === '*') {
      if (i !== segments.length - 1) {
        throw new Error(
          `Invalid Strapi route path "${rawPath}": wildcard "*" is only allowed as the final segment.`
        );
      }
      continue;
    }

    if (PARAM_SEGMENT_RE.test(segment) || STATIC_SEGMENT_RE.test(segment)) {
      continue;
    }

    throw new Error(
      `Invalid Strapi route path "${rawPath}": segment "${segment}" is outside Strapi's supported path syntax (static segments, ":param", ":param?", or trailing "*").`
    );
  }

  return normalized;
};

/**
 * Matches a normalized request pathname against a Strapi-owned route pattern
 * (static segments, `:param`, `:param?`, and trailing `*`), returning extracted
 * params on match or `null` otherwise. Zero external router dependency.
 */
export const matchStrapiRoutePath = (
  pattern: string,
  pathname: string
): Record<string, string> | null => {
  const normalizedPattern = validateStrapiRoutePath(pattern);
  const normalizedPath = normalizeRoutePath(pathname);

  const patternSegments = normalizedPattern === '/' ? [] : normalizedPattern.slice(1).split('/');
  const pathSegments = normalizedPath === '/' ? [] : normalizedPath.slice(1).split('/');

  const params: Record<string, string> = {};
  let pathIndex = 0;

  for (let i = 0; i < patternSegments.length; i += 1) {
    const segment = patternSegments[i];

    if (segment === '*') {
      return params;
    }

    if (segment.startsWith(':')) {
      const isOptional = segment.endsWith('?');
      const name = isOptional ? segment.slice(1, -1) : segment.slice(1);

      if (pathIndex >= pathSegments.length) {
        if (isOptional) {
          continue;
        }
        return null;
      }

      const rawValue = pathSegments[pathIndex];
      pathIndex += 1;
      try {
        params[name] = decodeURIComponent(rawValue);
      } catch {
        params[name] = rawValue;
      }
      continue;
    }

    if (pathIndex >= pathSegments.length || pathSegments[pathIndex] !== segment) {
      return null;
    }
    pathIndex += 1;
  }

  if (pathIndex !== pathSegments.length) {
    return null;
  }

  return params;
};

export interface RouteRegistry {
  add(route: HttpRouteDefinition): RouteRegistry;
  replace(method: HttpMethod, path: string, route: HttpRouteDefinition): RouteRegistry;
  use(middleware: HttpMiddleware): RouteRegistry;
  use(path: string, middleware: HttpMiddleware): RouteRegistry;
  list(): RouteDescriptor[];
  getRoutes(): readonly HttpRouteDefinition[];
  getMiddlewares(): readonly HttpMiddlewareRegistration[];
  readonly version: number;
}

/**
 * Strapi-owned route & middleware registry.
 * Stores plain data with zero dependency on Koa, `@koa/router`, or Hono.
 */
export const createRouteRegistry = (): RouteRegistry => {
  const routes: HttpRouteDefinition[] = [];
  const middlewares: HttpMiddlewareRegistration[] = [];
  let version = 0;

  const normalizeRoute = (route: HttpRouteDefinition): HttpRouteDefinition => {
    const method = route.method.toUpperCase() as HttpMethod;
    if (!VALID_METHODS.has(method)) {
      throw new Error(`Invalid Strapi route method "${route.method}".`);
    }

    const fullPath = validateStrapiRoutePath(joinRoutePath(route.prefix, route.path));
    return {
      ...route,
      method,
      path: fullPath,
    };
  };

  const registry: RouteRegistry = {
    get version() {
      return version;
    },

    add(route) {
      routes.push(normalizeRoute(route));
      version += 1;
      return registry;
    },

    replace(method, path, nextRoute) {
      const targetMethod = method.toUpperCase() as HttpMethod;
      const targetPath = validateStrapiRoutePath(path);
      const normalized = normalizeRoute(nextRoute);

      const index = routes.findIndex(
        (existing) => existing.method === targetMethod && existing.path === targetPath
      );

      if (index === -1) {
        routes.push(normalized);
      } else {
        routes[index] = normalized;
      }

      version += 1;
      return registry;
    },

    use(pathOrMiddleware: string | HttpMiddleware, maybeMiddleware?: HttpMiddleware) {
      if (typeof pathOrMiddleware === 'function') {
        middlewares.push({ middleware: pathOrMiddleware });
      } else if (maybeMiddleware) {
        middlewares.push({
          path: validateStrapiRoutePath(pathOrMiddleware),
          middleware: maybeMiddleware,
        });
      }
      version += 1;
      return registry;
    },

    list() {
      return routes.map((route) => ({
        method: route.method,
        methods:
          route.method === 'ALL'
            ? (['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as HttpMethod[])
            : [route.method],
        path: route.path,
        prefix: route.prefix,
        info: route.info,
      }));
    },

    getRoutes() {
      return routes;
    },

    getMiddlewares() {
      return middlewares;
    },
  };

  return registry;
};
