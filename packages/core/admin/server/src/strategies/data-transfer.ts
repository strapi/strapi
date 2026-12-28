import type { Core, Modules } from '@strapi/types';
import { differenceInHours, parseISO } from 'date-fns';
import { errors } from '@strapi/utils';
import { castArray } from 'lodash';

const { UnauthorizedError, ForbiddenError } = errors;

const resolveStrapi = (strapiInstance?: Core.Strapi): Core.Strapi => {
  if (strapiInstance) {
    return strapiInstance;
  }

  return strapi;
};

const extractTokenFromHeader = (authorization?: string) => {
  if (authorization) {
    const parts = authorization.split(/\s+/);

    if (parts[0].toLowerCase() !== 'bearer' || parts.length !== 2) {
      return null;
    }

    return parts[1];
  }

  return null;
};

/**
 * Authenticate the validity of a transfer token from an Authorization header
 */
export const authenticateHeader = async (authorization?: string, strapiInstance?: Core.Strapi) => {
  const app = resolveStrapi(strapiInstance);
  const transferService = app.service('admin::transfer');
  const { token: tokenService } = transferService;
  const token = extractTokenFromHeader(authorization);

  if (!token) {
    return { authenticated: false };
  }

  const transferToken = await tokenService.getBy({ accessKey: tokenService.hash(token) });

  // Check if the token exists
  if (!transferToken) {
    return { authenticated: false };
  }

  // Check if the token has expired
  const currentDate = new Date();

  if (transferToken.expiresAt != null) {
    const expirationDate = new Date(transferToken.expiresAt);

    if (expirationDate < currentDate) {
      return { authenticated: false, error: new UnauthorizedError('Token expired') };
    }
  }

  // Update token metadata if the token has not been used in the last hour
  const hoursSinceLastUsed = differenceInHours(currentDate, parseISO(transferToken.lastUsedAt));
  if (hoursSinceLastUsed >= 1) {
    await app.db.query('admin::api-token').update({
      where: { id: transferToken.id },
      data: { lastUsedAt: currentDate },
    });
  }

  // Generate an ability based on the token permissions
  const ability = await transferService.permission.engine.generateAbility(
    transferToken.permissions.map((action: any) => ({ action }))
  );

  return { authenticated: true, ability, credentials: transferToken };
};

/**
 * Authenticate the validity of the token
 *
 *  @type {import('.').AuthenticateFunction}
 */
export const authenticate = async (ctx: Modules.Http.HttpContext) => {
  const header = ctx.request?.header?.authorization ?? ctx.request?.headers?.authorization;
  const authorization = Array.isArray(header) ? header[0] : header;
  return authenticateHeader(authorization);
};

/**
 * Verify the token has the required abilities for the requested scope
 *
 *  @type {import('.').VerifyFunction}
 */
export const verify = async (auth: any, config: any = {}) => {
  const { credentials: transferToken, ability } = auth;

  if (!transferToken) {
    throw new UnauthorizedError('Token not found');
  }

  const currentDate = new Date();

  if (transferToken.expiresAt != null) {
    const expirationDate = new Date(transferToken.expiresAt);
    // token has expired
    if (expirationDate < currentDate) {
      throw new UnauthorizedError('Token expired');
    }
  }

  if (!ability) {
    throw new ForbiddenError();
  }

  // Array.from fills holes: native every skips them, so a sparse scope array would pass unchecked.
  // A hole becomes undefined, and Strapi's ability.can throws a TypeError on a nullish action, so reject it first.
  const scopes: unknown[] = Array.from(castArray(config.scope ?? []));

  const isAllowed = scopes.every(
    (scope) => scope !== undefined && scope !== null && ability.can(scope)
  );

  if (!isAllowed) {
    throw new ForbiddenError();
  }
};

export const name = 'data-transfer';

/** @type {import('.').AuthStrategy} */
export default {
  name,
  authenticate,
  authenticateHeader,
  verify,
};
