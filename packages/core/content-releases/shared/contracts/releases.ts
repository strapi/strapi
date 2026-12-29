import { errors } from '@strapi/utils';
import type { SanitizedAdminUser } from '@strapi/admin/strapi-server';
import type { Modules } from '@strapi/types';
import type { Entity, UserInfo } from '../types';
import type { ReleaseAction } from './release-actions';
import type { ReleaseCondition, ReleaseFailureReason, ReleaseStatus } from '../constants';

export type { ReleaseCondition, ReleaseFailureReason, ReleaseStatus };

export interface Release extends Entity {
  name: string;
  releasedAt: string | null;
  scheduledAt: string | null;
  status: ReleaseStatus;
  // We save scheduledAt always in UTC, but users can set the release in a different timezone to show that in the UI for everyone
  timezone: string | null;
  releaseCondition: ReleaseCondition;
  // Null while the release is planned
  totalPublishedEntries: number | null;
  totalUnpublishedEntries: number | null;
  totalSkippedEntries: number | null;
  failureReason: ReleaseFailureReason | null;
  actions: ReleaseAction[];
  // Set when a plugin makes the release read-only, with the reason it gives
  readOnly?: true;
  readOnlyReason?: string;
}

export type Pagination = {
  page: number;
  pageSize: number;
  pageCount: number;
  total: number;
};

export interface ReleaseDataResponse extends Omit<Release, 'actions'> {
  actions: {
    meta: {
      count: number;
      // Planned releases only: the publish entries that aren't publishable now
      notReadyCount?: number;
    };
  };
  createdBy: SanitizedAdminUser;
}

export interface ReleaseForContentTypeEntryDataResponse extends Omit<Release, 'actions'> {
  // Never set by core: a plugin flags the entries a user can't change, as on the release actions
  actions: Array<ReleaseAction & { readOnly?: boolean; readOnlyReason?: string }>;
}

/**
 * GET /content-releases/ - Get releases paginated
 */
export declare namespace GetReleases {
  export interface Request {
    state: {
      userAbility: {};
    };
    query?: Partial<Pick<Pagination, 'page' | 'pageSize'>> & {
      // Any field of the release, e.g. filters[status][$in][0]=failed
      filters?: Modules.Documents.Params.Filters.Any<'plugin::content-releases.release'>;
      // e.g. 'updatedAt:desc'
      sort?: string | string[];
    };
  }

  export interface Response {
    data: ReleaseDataResponse[];
    meta: {
      pagination?: Pagination;
      pendingReleasesCount?: number;
      // How many releases have each status, whatever the filters
      statusCounts: Record<ReleaseStatus, number>;
    };
    error?: errors.ApplicationError;
  }
}

/**
 * GET /content-releases/findByDocumentAttached - Get releases paginated
 */
export declare namespace GetReleasesByDocumentAttached {
  export interface Request {
    state: {
      userAbility: {};
    };
    query: {
      contentType: string;
      entryDocumentId: ReleaseAction['entryDocumentId'];
      locale?: string;
      hasEntryAttached?: boolean;
    };
  }

  export interface Response {
    data: ReleaseForContentTypeEntryDataResponse[];
    error?: errors.ApplicationError;
  }
}

/**
 * GET /content-releases/mapEntriesToReleases - Map entries to releases
 */
export declare namespace MapEntriesToReleases {
  export interface Request {
    query: {
      contentTypeUid: ReleaseAction['contentType'];
      documentIds: ReleaseAction['entryDocumentId'][];
      locale?: ReleaseAction['locale'];
    };
  }

  export interface Response {
    data: {
      [documentId: ReleaseAction['entryDocumentId']]: Pick<Release, 'id' | 'name'>[];
    };
  }
}

/**
 * GET /content-releases/:id - Get a single release
 */
export declare namespace GetRelease {
  export interface Request {
    state: {
      userAbility: {};
    };
    params: {
      id: Release['id'];
    };
  }

  export interface Response {
    data: ReleaseDataResponse;
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/**
 * POST /content-releases/ - Create a release
 */
export declare namespace CreateRelease {
  export interface Request {
    state: {
      user: UserInfo;
    };
    body: {
      name: string;
      scheduledAt: Date | null;
      timezone: string | null;
      releaseCondition?: ReleaseCondition;
      /** Values of the fields plugins add to the release form, by plugin id */
      plugins?: Record<string, unknown> | null;
    };
  }

  export interface Response {
    data: ReleaseDataResponse;
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * POST /content-releases/:id/create-from-skipped-entries - Create a release from the entries a
 * partial or failed release skipped
 */
export declare namespace CreateReleaseFromSkippedEntries {
  export interface Request {
    state: {
      user: UserInfo;
    };
    params: {
      id: Release['id'];
    };
    body: CreateRelease.Request['body'] & {
      // The skipped entries to carry over; all of them if omitted
      actionIds?: ReleaseAction['id'][];
    };
  }

  export interface Response {
    data: ReleaseDataResponse;
    error?: errors.ApplicationError | errors.ValidationError | errors.NotFoundError;
  }
}

/**
 * PUT /content-releases/:id - Update a release
 */
export declare namespace UpdateRelease {
  export interface Request {
    state: {
      user: UserInfo;
    };
    params: {
      id: Release['id'];
    };
    body: {
      name: string;
      // The schedule is replaced as a whole: an omitted or null scheduledAt unschedules the
      // release, and an omitted or null timezone is cleared
      scheduledAt?: Date | null;
      timezone?: string | null;
      releaseCondition?: ReleaseCondition;
      /** Values of the fields plugins add to the release form, by plugin id */
      plugins?: Record<string, unknown> | null;
    };
  }

  export interface Response {
    data: ReleaseDataResponse;
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * DELETE /content-releases/:id - Delete a release
 */
export declare namespace DeleteRelease {
  export interface Request {
    state: {
      user: UserInfo;
    };
    params: {
      id: Release['id'];
    };
  }

  export interface Response {
    data: ReleaseDataResponse;
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/**
 * POST /content-releases/:releaseId/publish - Publish a release
 */
export declare namespace PublishRelease {
  export interface Request {
    state: {
      user: UserInfo;
    };
    params: {
      id: Release['id'];
    };
  }

  export interface Response {
    data: ReleaseDataResponse;
    meta: {
      totalEntries: number;
      totalPublishedEntries: number;
      totalUnpublishedEntries: number;
      totalSkippedEntries: number;
    };
    // A run that failed sends the release it froze with its error, as a 400: a validation error
    // keeps its details, an unexpected error is named but not quoted. Another application error is
    // sent as is, without the release. A refused publish never ran, so it has no release.
    error?:
      | errors.ApplicationError
      | errors.ValidationError<string, { release?: Omit<Release, 'actions'> }>;
  }
}
