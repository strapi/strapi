import type { errors } from '@strapi/utils';
import type { SanitizedAdminUser, Permission } from './shared';

/**
 * GET /users/me - Log in as an admin user
 */
export declare namespace GetMe {
  export interface Request {
    query: {};
    body: {};
  }

  export interface Response {
    data: SanitizedAdminUser & {
      /** False for an account that signs in only through its identity provider. */
      hasLocalPassword: boolean;
    };
    error?: errors.ApplicationError;
  }
}

/**
 * PUT /users/me - Update the current admin user
 */
export declare namespace UpdateMe {
  export interface BaseRequestBody {
    password?: string;
    /** Required to change the email or the password. An account with two-factor authentication
     * also sends a step-up token for `users.me.credentials` in the `X-Strapi-Reauth` header. */
    currentPassword?: string;
    email?: string;
    firstname?: string;
    lastname?: string;
    username?: string;
    preferedLanguage?: string;
  }

  export interface Request {
    query: {};
    body: BaseRequestBody;
  }

  export interface Response {
    data: SanitizedAdminUser & { hasLocalPassword: boolean };
    error?:
      | errors.ApplicationError
      | errors.ValidationError<'ValidationError', { currentPassword: ['Invalid credentials'] }>
      | errors.YupValidationError;
  }
}

/**
 * GET /users/me/permissions - Get the permissions of the current admin user
 */
export declare namespace GetOwnPermissions {
  export interface Request {
    query: {};
    body: {};
  }

  export interface Response {
    data: Permission[];
    error?: errors.ApplicationError;
  }
}
