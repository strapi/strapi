import type { Core } from '@strapi/types';

export const FUTURE_FLAG = 'unstableAdminMfa';

/**
 * Whether the two-factor feature is registered at all: its routes, policy, middleware, actions,
 * lifecycles and boot work. Read at startup, unlike the `admin.auth.mfa.enabled` kill switch,
 * which `admin::mfa`'s `isEnabled` reads on every call and which only matters while this is on.
 */
export const isMfaFlagOn = (strapi: Core.Strapi): boolean =>
  strapi.features.future.isEnabled(FUTURE_FLAG);
