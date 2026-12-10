import type { Core } from '@strapi/types';

import { isMfaFlagOn } from './flag';

/**
 * `strapi.db.query` for a two-factor model. The models are registered only with the future flag on,
 * so a query against one with the flag off would fail deep in the query engine; this fails first,
 * naming the cause. Paths reachable with the flag off check `isMfaFlagOn` and return before they
 * get here: this is the backstop, not the gate.
 */
export const createMfaQuery =
  (strapi: Core.Strapi) =>
  (uid: string): ReturnType<Core.Strapi['db']['query']> => {
    if (!isMfaFlagOn(strapi)) {
      throw new Error(
        `${uid} is only registered while the unstableAdminMfa future flag is on. Check isMfaFlagOn before querying it.`
      );
    }
    return strapi.db.query(uid as Parameters<Core.Strapi['db']['query']>[0]);
  };
