import type { Core, UID } from '@strapi/types';

import { curry, omit } from 'lodash';
import {
  parseHasPublishedVersionQueryParam,
  hasPublishedVersionBooleanToPublicationFilterMode,
  type PublicationFilterMode,
} from '@strapi/utils';

import { parsePublicationFilter, getPublicationFilterCondition } from '../publication-filter';

import { pickAllowedQueryParams, type DocumentQueryParams } from '../params';

const transformParamsToQuery = curry(
  (uid: UID.Schema, params: Core.IsStrict extends true ? DocumentQueryParams : any) => {
    const rawParams: Parameters<typeof pickAllowedQueryParams>[0] = params ?? {};
    const allowlisted = pickAllowedQueryParams(rawParams);
    const query = strapi.get('query-params').transform(uid, allowlisted);

    const explicitPublicationFilter = parsePublicationFilter(allowlisted.publicationFilter);
    const legacyHasPublishedVersion = parseHasPublishedVersionQueryParam(
      rawParams.hasPublishedVersion
    );

    let effectivePublicationFilter: PublicationFilterMode | undefined = explicitPublicationFilter;
    if (effectivePublicationFilter === undefined && legacyHasPublishedVersion !== undefined) {
      effectivePublicationFilter =
        hasPublishedVersionBooleanToPublicationFilterMode(legacyHasPublishedVersion);
    }

    const status: 'draft' | 'published' =
      allowlisted.status === 'published' ? 'published' : 'draft';

    const baseWhere = { ...params?.lookup, ...query.where };

    // `transformQueryParams` leaves `publicationFilter` / `hasPublishedVersion` on the query object
    // via `...rest`; the DB layer must not receive them as extra top-level keys.
    const queryWithoutPublicationParams = omit(query, [
      'publicationFilter',
      'hasPublishedVersion',
    ] as const);

    // Publication filtering must go through `query.filters`, not only `where`, so the same
    // cohort logic applies to nested populate queries (each sub-query uses `meta.uid`).
    // Merging into `where` alone breaks populate cascade — see has-published-version API tests.
    if (effectivePublicationFilter !== undefined) {
      const existingFilters = query.filters;

      const wrappedFilters = ({ meta, ...rest }: { meta: { uid: UID.Schema } }) => {
        let existingResult = {};
        if (typeof existingFilters === 'function') {
          // The database query builder calls it with its metadata of the queried model, of which
          // filters read the `uid`.
          existingResult =
            existingFilters({ meta, ...rest } as Parameters<typeof existingFilters>[0]) || {};
        } else if (existingFilters) {
          existingResult = existingFilters;
        }

        const publicationCondition = getPublicationFilterCondition(
          meta.uid,
          effectivePublicationFilter,
          status
        );

        if (publicationCondition && Object.keys(publicationCondition).length > 0) {
          const conditions = [existingResult, publicationCondition].filter(
            (c) => Object.keys(c).length
          );
          return { $and: conditions };
        }

        return existingResult;
      };

      const transformedQuery = {
        ...queryWithoutPublicationParams,
        filters: wrappedFilters,
        where: baseWhere,
      };

      return transformedQuery;
    }

    const transformedQuery = { ...queryWithoutPublicationParams, where: baseWhere };

    return transformedQuery;
  }
);

export { transformParamsToQuery };
