import type { Schema, Modules, UID, Struct, Data } from '@strapi/types';
import type { errors } from '@strapi/utils';
import type { Release, Pagination } from './releases';
import type { Entity } from '../types';
import type { ReleaseActionFilter, ReleaseActionOutcome } from '../constants';

export type { ReleaseActionFilter, ReleaseActionOutcome };

export type ReleaseActionEntryType = 'single-types' | 'collection-types';

export type ReleaseActionEntry = Modules.Documents.AnyDocument & {
  // Entity attributes
  [key: string]: Schema.Attribute.AnyAttribute;
} & {
  locale?: string;
};

export interface StageRef {
  id: Data.ID;
  name: string;
}

/** Why the entry wasn't released: what the run saw, kept as it was */
export interface ReleaseActionReason {
  /** Field paths and messages. Each error's `value` is dropped, and so is the value a type-mismatch message ends with */
  validation?: { errors: { path: string[]; message: string }[] };
  stage?: { entryStage: StageRef | null; requiredStage: StageRef };
  /**
   * The error's name, and its database driver's code when it has one (e.g. `23505`,
   * `ER_DUP_ENTRY`): a driver's error name can be as vague as `error`. Its message only for an
   * application error, which is meant for the client: any other error's message can carry row
   * contents.
   */
  error?: { name: string; message?: string; code?: string };
}

export interface ReleaseAction extends Entity {
  type: 'publish' | 'unpublish';
  // Null when the entry was deleted after its release froze
  entry: ReleaseActionEntry | null;
  contentType: UID.ContentType;
  entryDocumentId: ReleaseActionEntry['documentId'];
  locale?: string;
  release: Release;
  isEntryValid: boolean;
  // Null while the release is planned
  outcome: ReleaseActionOutcome | null;
  reason: ReleaseActionReason | null;
  status: 'draft' | 'published' | 'modified' | null;
}

export interface FormattedReleaseAction extends Entity {
  type: 'publish' | 'unpublish';
  entry: ReleaseActionEntry | null;
  entryDocumentId: ReleaseAction['entryDocumentId'];
  contentType: {
    uid: UID.ContentType;
    mainFieldValue?: string;
    displayName: string;
  };
  locale?: {
    name: string;
    code: string;
  };
  release: Release;
  status: ReleaseAction['status'];
  isEntryValid: boolean;
  outcome: ReleaseActionOutcome | null;
  reason: ReleaseActionReason | null;
  // Never set by core: a plugin flags the entries a user can't change, with a reason
  readOnly?: boolean;
  readOnlyReason?: string;
}

/**
 * POST /content-releases/:releaseId/actions - Create a release action
 */
export declare namespace CreateReleaseAction {
  export interface Request {
    params: {
      releaseId: Release['id'];
    };
    body: {
      type: ReleaseAction['type'];
      contentType: UID.ContentType;
      entryDocumentId?: ReleaseActionEntry['documentId'];
      locale?: ReleaseActionEntry['locale'];
    };
  }

  export interface Response {
    data: ReleaseAction;
    error?: errors.ApplicationError | errors.ValidationError | errors.NotFoundError;
  }
}

/**
 * POST /content-releases/:releaseId/actions/bulk - Create multiple release actions
 */
export declare namespace CreateManyReleaseActions {
  export interface Request {
    params: {
      releaseId: Release['id'];
    };
    body: Array<{
      type: ReleaseAction['type'];
      contentType: UID.ContentType;
      entryDocumentId: ReleaseActionEntry['documentId'];
      locale?: ReleaseActionEntry['locale'];
    }>;
  }

  export interface Response {
    data: Array<ReleaseAction>;
    meta: {
      totalEntries: number;
      entriesAlreadyInRelease: number;
    };
    error?: errors.ApplicationError | errors.ValidationError | errors.NotFoundError;
  }
}

/**
 * GET /content-releases/:id/actions - Get all release actions
 */

export interface Stage extends Entity {
  color: string;
  name: string;
}

// `plugin::<pluginId>` for a group by a plugin added
export type ReleaseActionGroupBy = 'contentType' | 'action' | 'locale' | `plugin::${string}`;
export declare namespace GetReleaseActions {
  export interface Request {
    params: {
      releaseId: Release['id'];
    };
    query?: Partial<Pick<Pagination, 'page' | 'pageSize'>> & {
      groupBy?: ReleaseActionGroupBy;
      filter?: ReleaseActionFilter;
      // Any field of the release action, narrowing the result further
      filters?: Modules.Documents.Params.Filters.Any<'plugin::content-releases.release-action'>;
    };
  }

  export interface Response {
    data: {
      [key: string]: Array<FormattedReleaseAction>;
    };
    meta: {
      pagination: Pagination;
      contentTypes: Record<
        Struct.ContentTypeSchema['uid'],
        Struct.ContentTypeSchema & { hasReviewWorkflow: boolean; stageRequiredToPublish?: Stage }
      >;
      components: Record<Struct.ComponentSchema['uid'], Struct.ComponentSchema>;
    };
  }
}

/*
 * DELETE /content-releases/:releaseId/actions/:actionId - Delete a release action
 */
export declare namespace DeleteReleaseAction {
  export interface Request {
    params: {
      actionId: ReleaseAction['id'];
      releaseId: Release['id'];
    };
  }

  export interface Response {
    data: ReleaseAction;
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/*
 * PUT /content-releases/:releaseId/actions/:actionId - Update a release action
 */
export declare namespace UpdateReleaseAction {
  export interface Request {
    params: {
      actionId: ReleaseAction['id'];
      releaseId: ReleaseAction['id'];
    };
    body: {
      type: ReleaseAction['type'];
    };
  }

  export interface Response {
    data: ReleaseAction;
    error?: errors.ApplicationError | errors.ValidationError | errors.NotFoundError;
  }
}
