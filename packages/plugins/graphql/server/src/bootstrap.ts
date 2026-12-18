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

export const getTelemetryProviderName = (provider?: string | GraphQLProviderModule): string => {
  if (provider === undefined) {
    return DEFAULT_GRAPHQL_PROVIDER;
  }

  if (typeof provider !== 'string') {
    return 'custom';
  }

  const trimmed = provider.trim();
  if (!trimmed || trimmed.startsWith('.') || trimmed.startsWith('/') || trimmed.includes('\\')) {
    return 'custom';
  }

  return trimmed;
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

  strapi.telemetry
    ?.send('didInitializePluginGraphQL', {
      groupProperties: {
        graphqlProvider: getTelemetryProviderName(providerConfig),
      },
    })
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
        utils.playground.isEnabled() &&
        ctx.request.header.accept?.includes('text/html');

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
