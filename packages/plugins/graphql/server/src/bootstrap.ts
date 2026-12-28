import { isEmpty } from 'lodash';
import depthLimit from 'graphql-depth-limit';
import type { ValidationRule } from 'graphql';
import type { Core } from '@strapi/types';

import { abortFieldsOnClientDisconnect } from './abort-disconnected-request';
import { formatGraphqlError } from './format-graphql-error';
import { createFetchBridgeHandler, type StrapiHttpRouteContext } from './http-bridge';
import {
  createGraphQLProvider,
  DEFAULT_GRAPHQL_PROVIDER,
  type GraphQLProviderModule,
} from './providers';

const OFFICIAL_GRAPHQL_PROVIDER_RE = /^@strapi\/provider-graphql-[a-z0-9-]+$/;
const GRAPHQL_OPERATION_QUERY_PARAMS = ['query', 'operationName', 'variables', 'extensions'];

export const getTelemetryProviderName = (provider?: string | GraphQLProviderModule): string => {
  if (provider === undefined) {
    return DEFAULT_GRAPHQL_PROVIDER;
  }

  if (typeof provider !== 'string') {
    return 'custom';
  }

  const trimmed = provider.trim();
  return OFFICIAL_GRAPHQL_PROVIDER_RE.test(trimmed) ? trimmed : 'custom';
};

const hasGraphQLQueryParams = (rawUrl: string): boolean => {
  const queryIndex = rawUrl.indexOf('?');
  if (queryIndex === -1) {
    return false;
  }
  const params = new URLSearchParams(rawUrl.slice(queryIndex + 1));
  return GRAPHQL_OPERATION_QUERY_PARAMS.some((key) => params.has(key));
};

const parseAcceptQuality = (params: string[]): number => {
  for (const param of params) {
    const [key, value] = param.split('=').map((part) => part.trim().toLowerCase());
    if (key === 'q') {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
    }
  }
  return 1;
};

/**
 * Returns true only when `text/html` is explicitly accepted with q > 0 and has
 * higher (or equal, appearing earlier) priority than JSON / GraphQL media types.
 */
export const prefersHtmlAccept = (acceptHeader?: string): boolean => {
  if (!acceptHeader) {
    return false;
  }

  let htmlQuality = 0;
  let htmlIndex = Number.POSITIVE_INFINITY;
  let jsonQuality = 0;
  let jsonIndex = Number.POSITIVE_INFINITY;

  const entries = acceptHeader.split(',');
  for (let i = 0; i < entries.length; i += 1) {
    const [rawType, ...params] = entries[i].split(';').map((part) => part.trim());
    const type = rawType.toLowerCase();
    const quality = parseAcceptQuality(params);

    if (type === 'text/html') {
      if (quality > htmlQuality) {
        htmlQuality = quality;
        htmlIndex = i;
      }
    } else if (
      type === 'application/json' ||
      type === 'application/graphql-response+json' ||
      type === 'application/*' ||
      type === '*/*'
    ) {
      if (quality > jsonQuality) {
        jsonQuality = quality;
        jsonIndex = i;
      }
    }
  }

  if (htmlQuality <= 0) {
    return false;
  }

  if (htmlQuality !== jsonQuality) {
    return htmlQuality > jsonQuality;
  }

  return htmlIndex < jsonIndex;
};

type OperationLimitConfig = {
  depthLimit?: unknown;
  maxLimit?: unknown;
};

export const getOperationLimitsWarning = ({
  depthLimit: configuredDepthLimit,
  maxLimit,
}: OperationLimitConfig): string | undefined => {
  const unboundedOrInvalidKeys: string[] = [];

  if (
    typeof configuredDepthLimit !== 'number' ||
    !Number.isFinite(configuredDepthLimit) ||
    configuredDepthLimit <= 0
  ) {
    unboundedOrInvalidKeys.push('depthLimit');
  }

  if (typeof maxLimit !== 'number' || !Number.isFinite(maxLimit) || maxLimit <= 0) {
    unboundedOrInvalidKeys.push('maxLimit');
  }

  if (unboundedOrInvalidKeys.length === 0) {
    return undefined;
  }

  return `Built-in GraphQL operation limits are unbounded or invalid for: ${unboundedOrInvalidKeys.join(', ')}. Configure these limits (for example: defaultLimit: 25, maxLimit: 100, depthLimit: 10). Custom provider validation rules may independently enforce limits. See https://docs.strapi.io/cms/configurations/plugins.`;
};

export const resolveLandingPageEnabled = (strapi: Core.Strapi): boolean => {
  const { config } = strapi.plugin('graphql');
  const configLandingPage = config<boolean | ((strapi?: Core.Strapi) => boolean) | undefined>(
    'landingPage'
  );
  const isProduction = process.env.NODE_ENV === 'production';

  if (typeof configLandingPage === 'boolean') {
    return configLandingPage;
  }

  if (typeof configLandingPage === 'function') {
    return Boolean(configLandingPage(strapi));
  }

  if (configLandingPage === undefined) {
    return !isProduction;
  }

  strapi.log.warn(
    'Your GraphQL landing page has been disabled because there is a problem with your GraphQL settings'
  );
  return false;
};

export async function bootstrap({ strapi }: { strapi: Core.Strapi }) {
  // Generate the GraphQL schema for the content API
  const schema = strapi.plugin('graphql').service('content-api').buildSchema();

  if (isEmpty(schema)) {
    strapi.log.warn('The GraphQL schema has not been generated because it is empty');
    return;
  }

  const { config } = strapi.plugin('graphql');
  const utils = strapi.plugin('graphql').service('utils');

  const path: string = config('endpoint');
  const configuredDepthLimit = config('depthLimit');
  const maxLimit = config('maxLimit');
  const operationLimitsWarning = getOperationLimitsWarning({
    depthLimit: configuredDepthLimit,
    maxLimit,
  });

  if (operationLimitsWarning) {
    strapi.log.warn(operationLimitsWarning);
  }

  abortFieldsOnClientDisconnect(schema);

  const landingPage = resolveLandingPageEnabled(strapi);
  const providerConfig = config<string | GraphQLProviderModule | undefined>('provider');
  const providerOptions = config<Record<string, unknown>>('providerOptions') ?? {};

  const validationRules: ValidationRule[] = [
    depthLimit(configuredDepthLimit as number) as unknown as ValidationRule,
  ];

  const provider = await createGraphQLProvider(providerConfig, {
    schema,
    endpoint: path,
    landingPage,
    validationRules,
    formatError: formatGraphqlError,
    providerOptions,
  });

  (strapi.plugin('graphql') as unknown as { provider?: typeof provider }).provider = provider;
  utils.playground.setEnabled(provider.isPlaygroundEnabled());

  Promise.resolve()
    .then(() =>
      strapi.telemetry?.send('didInitializePluginGraphQL', {
        groupProperties: {
          graphqlProvider: getTelemetryProviderName(providerConfig),
        },
      })
    )
    .catch(() => {});

  const configuredMaxBodySize = config<number | undefined>('maxBodySize');
  const fetchBridge = createFetchBridgeHandler(provider, {
    maxBodySize:
      typeof configuredMaxBodySize === 'number' &&
      Number.isFinite(configuredMaxBodySize) &&
      configuredMaxBodySize > 0
        ? configuredMaxBodySize
        : undefined,
  });

  // Create the route handlers for Strapi (auth + framework-agnostic Fetch bridge)
  const handler: Core.MiddlewareHandler[] = [
    (ctx, next) => {
      ctx.state.route = {
        info: {
          // Indicate it's a content API route
          type: 'content-api',
        },
      };

      const isPlaygroundRequest =
        ctx.request.method === 'GET' &&
        (ctx.request.path ?? ctx.request.url) === path &&
        !hasGraphQLQueryParams(ctx.request.url) &&
        utils.playground.isEnabled() &&
        prefersHtmlAccept(ctx.request.header.accept);

      // Skip authentication for the GraphQL Playground UI
      if (isPlaygroundRequest) {
        return next();
      }

      return strapi.auth.authenticate(ctx, next);
    },
    (ctx) => fetchBridge(ctx as unknown as StrapiHttpRouteContext),
  ];

  strapi.server.routes([
    {
      method: 'ALL',
      path,
      handler,
      config: {
        auth: false,
      },
    },
  ]);

  // Register destroy behavior
  strapi.plugin('graphql').destroy = async () => {
    await provider.destroy?.();
  };
}
