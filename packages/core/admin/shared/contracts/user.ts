import { errors } from '@strapi/utils';

import type { Data, Modules } from '@strapi/types';
import type {
  AdminUserCreationPayload,
  AdminUserUpdatePayload,
  Pagination,
  PluginInputValues,
  SanitizedAdminUser,
} from './shared';

/**
 * /create - Create an admin user
 */
export declare namespace Create {
  export interface Request {
    body: AdminUserCreationPayload & { plugins?: PluginInputValues | null };
    query: {};
  }

  export interface Response {
    data: SanitizedAdminUser;
    error?: errors.ApplicationError | errors.YupValidationError;
  }
}

/**
 * /create - Create an admin user
 */
export declare namespace Create {
  export interface Request {
    body: AdminUserCreationPayload & { plugins?: PluginInputValues | null };
    query: {};
  }

  export interface Response {
    data: SanitizedAdminUser;
    error?: errors.ApplicationError | errors.YupValidationError;
  }
}

/**
 * /find - Find admin users
 */

export declare namespace FindAll {
  // TODO make the types for this
  export interface Request {
    body: {};
    query: Modules.EntityService.Params.Pick<'admin::user', 'filters' | '_q'> & {
      [key: string]: any;
    };
  }

  export interface Response {
    data: {
      results: Array<SanitizedAdminUser & AdminUserMfaState>;
      pagination: Pagination;
    };
    error?: errors.ApplicationError;
  }
}
/**
 * Enforcement state appended to `GET /admin/users` and `GET /admin/users/:id` while the feature is
 * on: all of it for callers holding `admin::users.update`, only `mfaLockedAt` for other readers.
 */
export interface AdminUserMfaState {
  mfaEnabledAt?: string | Date | null;
  mfaGraceUntil?: string | Date | null;
  mfaLockedAt?: string | Date | null;
  /** Whether the enforcement settings require two-factor authentication of this account now,
   * exemptions applied. Tells a required account that has not started its grace period yet from
   * one that is not required at all. */
  mfaRequired?: boolean;
  /** The account's active factors. Sent with the rest of the state to `admin::users.update`. */
  mfaFactors?: { totp: boolean; passkeys: number };
}

/**
 * /findOne - Find an admin user
 */
export declare namespace FindOne {
  export interface Request {
    body: {};
    query: {};
  }

  export interface Params {
    id: Data.ID;
  }

  export interface Response {
    data: SanitizedAdminUser &
      AdminUserMfaState & {
        /** The user has not completed their invitation yet: a new link can be issued for them. */
        isRegistrationPending?: boolean;
      };
    error?: errors.ApplicationError;
  }
}

/**
 * /users/:id/registration-token - Issue a new invitation link for a user who has not registered
 */
export declare namespace RegenerateRegistrationToken {
  export interface Request {
    body: {};
    query: {};
  }

  export interface Params {
    id: Data.ID;
  }

  export interface Response {
    data: {
      /** The plaintext token, returned this once: only its hash is stored. */
      registrationToken: string;
      registrationTokenExpiresAt: string;
    };
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}
/**
 * /update - Update an admin user
 */
export declare namespace Update {
  export interface Request {
    body: AdminUserUpdatePayload & {
      plugins?: PluginInputValues | null;
      /** The password of the admin making the request: required to change a user's email or
       * password (and, with two-factor authentication on, roles), unless that admin has no local
       * password. With two-factor authentication on, an admin who has a second factor, or no local
       * password, also sends a step-up token for `users.credentials` naming this user, in the
       * `X-Strapi-Reauth` header. */
      currentPassword?: string;
    };
    query: {};
  }

  export interface Params {
    id: Data.ID;
  }

  export interface Response {
    data: SanitizedAdminUser;
    error?: errors.ApplicationError | errors.YupValidationError;
  }
}

/**
 * /deleteOne - Delete an admin user
 */
export declare namespace DeleteOne {
  export interface Request {
    body: {};
    query: {};
  }

  export interface Params {
    id: Data.ID;
  }

  export interface Response {
    data: SanitizedAdminUser;
    error?: errors.ApplicationError;
  }
}

/**
 * /users/batch-delete - Delete admin users
 */
export declare namespace DeleteMany {
  export interface Request {
    body: {
      ids: Data.ID[];
    };
    query: {};
  }

  export interface Response {
    data: SanitizedAdminUser[];
    error?: errors.ApplicationError | errors.YupValidationError;
  }
}
