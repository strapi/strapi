import type { Core } from '@strapi/types';

import { REAUTH_HEADER } from '../../../shared/contracts/mfa';

const CORS_MIDDLEWARE = 'strapi::cors';

/**
 * The `headers` of every `strapi::cors` entry of the app's middleware list, as the entry declares
 * them. A bare `'strapi::cors'` entry, an entry with no `config`, or no `headers` key keeps the
 * middleware's default list, which already includes the step-up header, and is left out.
 */
const customCorsHeaderLists = (middlewares: unknown): unknown[] => {
  if (!Array.isArray(middlewares)) {
    return [];
  }

  return middlewares.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || entry.name !== CORS_MIDDLEWARE) {
      return [];
    }

    const { config } = entry as { config?: unknown };
    if (typeof config !== 'object' || config === null || !('headers' in config)) {
      return [];
    }

    return [(config as { headers?: unknown }).headers];
  });
};

/**
 * Whether a `strapi::cors` `headers` value lets a browser send the step-up header. `@koa/cors`
 * takes a list or a comma-separated string, and with no value it allows whatever the preflight
 * asks for. Header names compare without case, and `'*'` allows any header.
 */
const allowsReauthHeader = (headers: unknown): boolean => {
  if (headers === undefined || headers === null) {
    return true;
  }

  let names: unknown[];
  if (Array.isArray(headers)) {
    names = headers;
  } else if (typeof headers === 'string') {
    names = headers.split(',');
  } else {
    // Not a value @koa/cors understands; nothing to compare against
    return true;
  }

  return names.some((name) => {
    if (typeof name !== 'string') {
      return false;
    }

    const trimmed = name.trim().toLowerCase();
    return trimmed === '*' || trimmed === REAUTH_HEADER.toLowerCase();
  });
};

/**
 * The step-up token travels in a request header. An admin served from another origin can only
 * send it if the API's CORS configuration allows it. The default list does; a custom `headers`
 * list replaces the default, so a deployment that sets one must name the header itself. Logs one
 * warning at startup when it does not.
 */
export const warnIfCorsBlocksReauthHeader = (strapi: Core.Strapi) => {
  const lists = customCorsHeaderLists(strapi.config.get('middlewares'));

  if (lists.every(allowsReauthHeader)) {
    return;
  }

  strapi.log.warn(
    `Admin two-factor authentication: the "${CORS_MIDDLEWARE}" middleware in config/middlewares sets its own "headers" list without "${REAUTH_HEADER}". ` +
      `Add "${REAUTH_HEADER}" to that list, or an admin panel served from another origin cannot confirm sensitive actions (enabling or disabling two-factor authentication, changing credentials).`
  );
};
