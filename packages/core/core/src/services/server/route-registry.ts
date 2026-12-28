import type { Core, Modules } from '@strapi/types';

type HttpMethod = Modules.Http.HttpMethod;
type HttpMiddleware = Modules.Http.HttpMiddleware;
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

const STANDARD_METHODS: readonly HttpMethod[] = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
];

const FORBIDDEN_PARAM_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

// Strapi-owned route path segment grammar:
// - static segments: `^[A-Za-z0-9._~-]+$` (excluding `.` and `..` dot-segments)
// - single-param mixed segments: `<static>:<name><static>` (e.g. `v:version`, `:slug.json`, `icon-:id.png`)
// - required named params: `:name`
// - trailing optional params: `:name?` (trailing positions only, not combinable with wildcard)
// - trailing catch-all wildcard: `*` or `*name` (final segment only)
const STATIC_SEGMENT_RE = /^[A-Za-z0-9._~-]+$/;
const PARAM_SEGMENT_RE = /^:([A-Za-z_][A-Za-z0-9_]*)$/;
const OPTIONAL_PARAM_SEGMENT_RE = /^:([A-Za-z_][A-Za-z0-9_]*)\?$/;
const MIXED_SEGMENT_RE = /^([A-Za-z0-9._~-]*):([A-Za-z_][A-Za-z0-9_]*)([A-Za-z0-9._~-]*)$/;
const WILDCARD_SEGMENT_RE = /^\*([A-Za-z_][A-Za-z0-9_]*)?$/;

export class MalformedRouteParamError extends Error {
  status = 400;

  constructor(rawValue: string) {
    super(`Malformed percent-encoded route parameter "${rawValue}".`);
    this.name = 'MalformedRouteParamError';
  }
}

export type CompiledSegment =
  | { kind: 'static'; value: string; weight: 5 }
  | { kind: 'mixed'; prefix: string; name: string; suffix: string; weight: 4 }
  | { kind: 'param'; name: string; weight: 3 }
  | { kind: 'optional'; name: string; weight: 2 }
  | { kind: 'wildcard'; name: string; weight: 1 };

export interface RouteRegistryEntryInput {
  method: HttpMethod;
  path: string;
  prefix?: string;
  info?: Core.RouteInfo;
  route?: Core.Route;
  handler: HttpMiddleware;
}

export interface CompiledRouteEntry {
  method: HttpMethod;
  path: string;
  prefix?: string;
  info?: Core.RouteInfo;
  route: Core.Route;
  handler: HttpMiddleware;
  segments: CompiledSegment[];
  descriptor: RouteDescriptor;
}

export interface CompiledMiddlewareEntry {
  path?: string;
  segments?: CompiledSegment[];
  middleware: HttpMiddleware;
}

export interface RouteRegistryMatch {
  matched: boolean;
  entry?: CompiledRouteEntry;
  params: Record<string, string>;
  path: string;
  allowedMethods: HttpMethod[];
}

export interface MatchedScopeMiddleware {
  middleware: HttpMiddleware;
  params: Record<string, string>;
}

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

const assertValidParamName = (rawPath: string, name: string, seenParams: Set<string>): void => {
  if (FORBIDDEN_PARAM_NAMES.has(name)) {
    throw new Error(
      `Invalid Strapi route path "${rawPath}": parameter name "${name}" is forbidden.`
    );
  }

  if (seenParams.has(name)) {
    throw new Error(`Invalid Strapi route path "${rawPath}": duplicate parameter name "${name}".`);
  }

  seenParams.add(name);
};

export const compileRoutePattern = (
  rawPath: string
): { normalized: string; segments: CompiledSegment[] } => {
  const normalized = normalizeRoutePath(rawPath);
  if (normalized === '/') {
    return { normalized, segments: [] };
  }

  const rawSegments = normalized.slice(1).split('/');
  const segments: CompiledSegment[] = [];
  const seenParams = new Set<string>();
  let seenOptional = false;

  for (let i = 0; i < rawSegments.length; i += 1) {
    const segment = rawSegments[i];

    // Reject `.` and `..` dot-segments explicitly
    if (segment === '.' || segment === '..') {
      throw new Error(
        `Invalid Strapi route path "${rawPath}": dot-segment "${segment}" is not allowed.`
      );
    }

    // Trailing catch-all wildcard: `*` or `*name`
    const wildcardMatch = WILDCARD_SEGMENT_RE.exec(segment);
    if (wildcardMatch) {
      if (i !== rawSegments.length - 1) {
        throw new Error(
          `Invalid Strapi route path "${rawPath}": wildcard "${segment}" is only allowed as the final segment.`
        );
      }

      if (seenOptional) {
        throw new Error(
          `Invalid Strapi route path "${rawPath}": optional parameter cannot be combined with trailing wildcard "${segment}".`
        );
      }

      const name = wildcardMatch[1] ?? '*';
      if (name !== '*') {
        assertValidParamName(rawPath, name, seenParams);
      }

      segments.push({ kind: 'wildcard', name, weight: 1 });
      continue;
    }

    // Trailing optional param: `:name?`
    const optionalMatch = OPTIONAL_PARAM_SEGMENT_RE.exec(segment);
    if (optionalMatch) {
      const name = optionalMatch[1];
      assertValidParamName(rawPath, name, seenParams);
      seenOptional = true;
      segments.push({ kind: 'optional', name, weight: 2 });
      continue;
    }

    // Any non-optional segment after an optional segment is invalid
    if (seenOptional) {
      throw new Error(
        `Invalid Strapi route path "${rawPath}": optional parameters are only allowed in trailing positions.`
      );
    }

    // Required named param: `:name`
    const paramMatch = PARAM_SEGMENT_RE.exec(segment);
    if (paramMatch) {
      const name = paramMatch[1];
      assertValidParamName(rawPath, name, seenParams);
      segments.push({ kind: 'param', name, weight: 3 });
      continue;
    }

    // Static segment
    if (STATIC_SEGMENT_RE.test(segment)) {
      segments.push({ kind: 'static', value: segment, weight: 5 });
      continue;
    }

    // Single-param mixed segment: `<static>:<name><static>`
    const mixedMatch = MIXED_SEGMENT_RE.exec(segment);
    if (mixedMatch) {
      const [, prefix, name, suffix] = mixedMatch;
      assertValidParamName(rawPath, name, seenParams);
      segments.push({ kind: 'mixed', prefix, name, suffix, weight: 4 });
      continue;
    }

    throw new Error(
      `Invalid Strapi route path "${rawPath}": segment "${segment}" is outside Strapi's supported path syntax (static segments, mixed "<static>:<param><static>", ":param", trailing ":param?", or trailing "*name").`
    );
  }

  return { normalized, segments };
};

/**
 * Parses a route path into Strapi's framework-agnostic normalized path and structured segments.
 * Rejects router-specific regexes (such as `path-to-regexp` inline patterns) so Strapi can
 * swap its internal router matcher without breaking user or plugin routes.
 */
export const parseStrapiRoutePath = (rawPath: string) => {
  return compileRoutePattern(rawPath);
};

const decodeParamValue = (rawValue: string): string => {
  try {
    return decodeURIComponent(rawValue);
  } catch {
    throw new MalformedRouteParamError(rawValue);
  }
};

export const matchCompiledSegments = (
  segments: readonly CompiledSegment[],
  pathSegments: readonly string[],
  isScope: boolean
): Record<string, string> | null => {
  const params: Record<string, string> = {};
  let pathIndex = 0;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];

    switch (seg.kind) {
      case 'static': {
        if (pathIndex >= pathSegments.length || pathSegments[pathIndex] !== seg.value) {
          return null;
        }
        pathIndex += 1;
        break;
      }

      case 'mixed': {
        if (pathIndex >= pathSegments.length) {
          return null;
        }
        const rawValue = pathSegments[pathIndex];
        if (
          !rawValue.startsWith(seg.prefix) ||
          !rawValue.endsWith(seg.suffix) ||
          rawValue.length <= seg.prefix.length + seg.suffix.length
        ) {
          return null;
        }
        const rawParam = rawValue.slice(
          seg.prefix.length,
          seg.suffix.length > 0 ? rawValue.length - seg.suffix.length : undefined
        );
        params[seg.name] = decodeParamValue(rawParam);
        pathIndex += 1;
        break;
      }

      case 'param': {
        if (pathIndex >= pathSegments.length) {
          return null;
        }
        params[seg.name] = decodeParamValue(pathSegments[pathIndex]);
        pathIndex += 1;
        break;
      }

      case 'optional': {
        if (pathIndex < pathSegments.length) {
          params[seg.name] = decodeParamValue(pathSegments[pathIndex]);
          pathIndex += 1;
        }
        break;
      }

      case 'wildcard': {
        const remaining = pathSegments.slice(pathIndex).map(decodeParamValue);
        params[seg.name] = remaining.join('/');
        return params;
      }

      default:
        return null;
    }
  }

  if (!isScope && pathIndex !== pathSegments.length) {
    return null;
  }

  return params;
};

export const splitNormalizedPath = (normalizedPath: string): string[] => {
  return normalizedPath === '/' ? [] : normalizedPath.slice(1).split('/');
};

/**
 * Matches a normalized request pathname against a Strapi-owned route pattern,
 * returning extracted params on match or `null` otherwise. Throws `MalformedRouteParamError`
 * if a captured parameter contains an invalid percent-encoding sequence.
 */
export const matchStrapiRoutePath = (
  pattern: string,
  pathname: string
): Record<string, string> | null => {
  const { segments } = compileRoutePattern(pattern);
  const pathSegments = splitNormalizedPath(normalizeRoutePath(pathname));
  return matchCompiledSegments(segments, pathSegments, false);
};

/**
 * Matches a request pathname against a Strapi-owned parameterized middleware scope
 * (e.g. `/content-manager/collection-types/:model` or `/content-type-builder/content-types/:uid?`).
 * Matches both exact paths and longer sub-paths, returning extracted params or `null`.
 */
export const matchScope = (pattern: string, pathname: string): Record<string, string> | null => {
  const { segments } = compileRoutePattern(pattern);
  const pathSegments = splitNormalizedPath(normalizeRoutePath(pathname));
  return matchCompiledSegments(segments, pathSegments, true);
};

/**
 * Compares segment specificity of two compiled route patterns.
 * Returns > 0 if `aSegments` is strictly more specific than `bSegments`, < 0 if `bSegments`
 * is more specific, 0 if tied.
 *
 * Precedence:
 * 1. Segment weight left-to-right: static (5) > mixed (4) > :param (3) > :param? (2) > * (1)
 * 2. For tied mixed segments: longer static literal (prefix + suffix) wins
 * 3. Exact segment count beats trailing optional/wildcard (shorter pattern wins)
 */
export const compareSegmentSpecificity = (
  aSegments: readonly CompiledSegment[],
  bSegments: readonly CompiledSegment[]
): number => {
  const minLen = Math.min(aSegments.length, bSegments.length);

  for (let i = 0; i < minLen; i += 1) {
    const segA = aSegments[i];
    const segB = bSegments[i];

    if (segA.weight !== segB.weight) {
      return segA.weight - segB.weight;
    }

    if (segA.kind === 'mixed' && segB.kind === 'mixed') {
      const staticDiff =
        segA.prefix.length + segA.suffix.length - (segB.prefix.length + segB.suffix.length);
      if (staticDiff !== 0) {
        return staticDiff;
      }
    }
  }

  if (aSegments.length !== bSegments.length) {
    return bSegments.length - aSegments.length;
  }

  return 0;
};

/**
 * Compares specificity of two routes that both matched the same request path.
 * Returns > 0 if `a` is strictly more specific than `b`, < 0 if `b` is more specific, 0 if tied.
 *
 * Precedence:
 * 1. Segment specificity (`compareSegmentSpecificity`)
 * 2. Specific method (exact=3 > HEAD->GET=2 > ALL=1)
 */
const compareRouteSpecificity = (
  a: CompiledRouteEntry,
  b: CompiledRouteEntry,
  aMethodRank: number,
  bMethodRank: number
): number => {
  const segmentDiff = compareSegmentSpecificity(a.segments, b.segments);
  if (segmentDiff !== 0) {
    return segmentDiff;
  }

  return aMethodRank - bMethodRank;
};

const getMethodMatchRank = (routeMethod: HttpMethod, requestMethod: string): number => {
  if (routeMethod === requestMethod) {
    return 3;
  }
  if (requestMethod === 'HEAD' && routeMethod === 'GET') {
    return 2;
  }
  if (routeMethod === 'ALL') {
    return 1;
  }
  return 0;
};

export interface RouteRegistry {
  add(route: RouteRegistryEntryInput): RouteRegistry;
  replace(method: HttpMethod, path: string, route: RouteRegistryEntryInput): RouteRegistry;
  removeAt(index: number, deleteCount?: number): CompiledRouteEntry[];
  use(middleware: HttpMiddleware): RouteRegistry;
  use(pattern: string, middleware: HttpMiddleware): RouteRegistry;
  match(method: string, pathname: string): RouteRegistryMatch | undefined;
  matchMiddlewares(pathname: string): MatchedScopeMiddleware[];
  list(): RouteDescriptor[];
  getRoutes(): readonly CompiledRouteEntry[];
  getMiddlewares(): readonly CompiledMiddlewareEntry[];
  readonly version: number;
}

/**
 * Strapi-owned unified route & scoped-middleware registry.
 * Stores plain compiled data with zero dependency on Koa, `@koa/router`, or Hono.
 */
export const createRouteRegistry = (): RouteRegistry => {
  const routes: CompiledRouteEntry[] = [];
  const middlewares: CompiledMiddlewareEntry[] = [];
  let version = 0;

  const compileEntry = (input: RouteRegistryEntryInput): CompiledRouteEntry => {
    const method = input.method.toUpperCase() as HttpMethod;
    if (!VALID_METHODS.has(method)) {
      throw new Error(`Invalid Strapi route method "${input.method}".`);
    }

    const rawFullPath = joinRoutePath(input.prefix, input.path);
    const { normalized: fullPath, segments } = compileRoutePattern(rawFullPath);

    const methods: HttpMethod[] = method === 'ALL' ? [...STANDARD_METHODS] : [method];

    const route: Core.Route = input.route ?? {
      method,
      path: fullPath,
      handler: input.handler,
      info: input.info ?? {},
    };

    const descriptor: RouteDescriptor = {
      method,
      methods,
      path: fullPath,
      ...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
      ...(input.info !== undefined ? { info: input.info as Record<string, unknown> } : {}),
    };

    return {
      method,
      path: fullPath,
      prefix: input.prefix,
      info: input.info,
      route,
      handler: input.handler,
      segments,
      descriptor,
    };
  };

  const registry: RouteRegistry = {
    get version() {
      return version;
    },

    add(route) {
      routes.push(compileEntry(route));
      version += 1;
      return registry;
    },

    replace(method, path, nextRoute) {
      const targetMethod = method.toUpperCase() as HttpMethod;
      if (!VALID_METHODS.has(targetMethod)) {
        throw new Error(`Invalid Strapi route method "${method}".`);
      }

      const targetPath = parseStrapiRoutePath(path).normalized;
      const nextEntry = compileEntry(nextRoute);

      let index = routes.findIndex(
        (existing) => existing.method === targetMethod && existing.path === targetPath
      );

      // If caller passed an unprefixed path alongside a prefixed `nextRoute`, also match the joined path
      if (index === -1 && nextRoute.prefix) {
        const joinedTargetPath = parseStrapiRoutePath(
          joinRoutePath(nextRoute.prefix, path)
        ).normalized;
        index = routes.findIndex(
          (existing) => existing.method === targetMethod && existing.path === joinedTargetPath
        );
      }

      if (index === -1) {
        routes.push(nextEntry);
      } else {
        routes[index] = nextEntry;
      }

      version += 1;
      return registry;
    },

    removeAt(index, deleteCount = 1) {
      const removed = routes.splice(index, deleteCount);
      if (removed.length > 0) {
        version += 1;
      }
      return removed;
    },

    use(patternOrMiddleware: string | HttpMiddleware, maybeMiddleware?: HttpMiddleware) {
      if (typeof patternOrMiddleware === 'function') {
        middlewares.push({ middleware: patternOrMiddleware });
      } else if (maybeMiddleware) {
        const { normalized, segments } = compileRoutePattern(patternOrMiddleware);
        middlewares.push({
          path: normalized,
          segments,
          middleware: maybeMiddleware,
        });
      }
      version += 1;
      return registry;
    },

    match(method, pathname) {
      const requestMethod = method.toUpperCase();
      const normalizedPath = normalizeRoutePath(pathname);
      const pathSegments = splitNormalizedPath(normalizedPath);

      let bestEntry: CompiledRouteEntry | undefined;
      let bestParams: Record<string, string> = {};
      let bestMethodRank = 0;

      const allowedSet = new Set<HttpMethod>();

      for (let i = 0; i < routes.length; i += 1) {
        const entry = routes[i];
        const params = matchCompiledSegments(entry.segments, pathSegments, false);
        if (params === null) {
          continue;
        }

        const methodRank = getMethodMatchRank(entry.method, requestMethod);
        if (methodRank > 0) {
          if (
            !bestEntry ||
            compareRouteSpecificity(entry, bestEntry, methodRank, bestMethodRank) > 0
          ) {
            bestEntry = entry;
            bestParams = params;
            bestMethodRank = methodRank;
          }
        } else if (entry.method === 'ALL') {
          for (const m of STANDARD_METHODS) {
            allowedSet.add(m);
          }
        } else {
          allowedSet.add(entry.method);
          if (entry.method === 'GET') {
            allowedSet.add('HEAD');
          }
        }
      }

      if (bestEntry) {
        return {
          matched: true,
          entry: bestEntry,
          params: bestParams,
          path: bestEntry.path,
          allowedMethods: [],
        };
      }

      if (allowedSet.size > 0) {
        const allowedMethods = STANDARD_METHODS.filter((m) => allowedSet.has(m));
        return {
          matched: false,
          params: {},
          path: normalizedPath,
          allowedMethods,
        };
      }

      return undefined;
    },

    matchMiddlewares(pathname) {
      const normalizedPath = normalizeRoutePath(pathname);
      const pathSegments = splitNormalizedPath(normalizedPath);
      const matched: MatchedScopeMiddleware[] = [];

      for (let i = 0; i < middlewares.length; i += 1) {
        const entry = middlewares[i];
        if (!entry.segments) {
          matched.push({ middleware: entry.middleware, params: {} });
          continue;
        }

        const params = matchCompiledSegments(entry.segments, pathSegments, true);
        if (params !== null) {
          matched.push({ middleware: entry.middleware, params });
        }
      }

      return matched;
    },

    list() {
      return routes.map((entry) => ({
        ...entry.descriptor,
        ...(entry.descriptor.methods ? { methods: [...entry.descriptor.methods] } : {}),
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
