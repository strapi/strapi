import type { errors } from '@strapi/utils';
import type { AdminUser, SanitizedAdminUser } from './shared';

/**
 * /login - Log in as an admin user
 */
export declare namespace Login {
  export interface Request {
    query: {
      user: Pick<AdminUser, 'email' | 'password'>;
    };
    body: Pick<AdminUser, 'email' | 'password'> & {
      deviceId?: string;
      rememberMe?: boolean;
    };
  }

  export interface Response {
    data: {
      // Primary token for the client to use. This is the short‑lived access token.
      token: string;
      accessToken?: string;
      user: Omit<SanitizedAdminUser, 'permissions'>;
    };
    errors?: errors.ApplicationError | errors.NotImplementedError;
  }
}

/** Sent instead of `Login.Response` when the account is enrolled: no session yet, so no cookie and
 * no access token. `challengeToken` authorises exactly one follow-up call.
 *
 * @experimental Behind the `unstableAdminMfa` future flag. */
export interface MfaChallengeResponse {
  data: {
    mfaRequired: true;
    challengeToken: string;
    expiresIn: number;
    /** Null when the organisation does not offer trust. Never absent. */
    trustedDeviceDays: number | null;
    /**
     * Which ways through this challenge the account has. Not a new disclosure: the challenge
     * already reveals the account is enrolled. Never absent. `passkey` needs a stored passkey, the
     * policy on and a deployment that can run a ceremony; `totp` can be false for an account whose
     * only factor is a passkey, which then signs in with a passkey or a recovery code.
     */
    factors: MfaChallengeFactors;
  };
}

/** @experimental Behind the `unstableAdminMfa` future flag. */
export interface MfaChallengeFactors {
  totp: boolean;
  passkey: boolean;
  recoveryCode: boolean;
}

/**
 * What `POST /login` answers with the feature on: a session, or a second-factor challenge. Narrow
 * on `'mfaRequired' in data` before treating it as a session.
 *
 * @experimental Behind the `unstableAdminMfa` future flag.
 */
export type LoginOrMfaChallenge =
  (Login.Response['data'] & MfaEnrolmentRequiredFields) | MfaChallengeResponse['data'];

/** The session is real; `mfaGraceUntil` is when the account locks if it stays unenrolled. */
export interface MfaEnrolmentRequiredFields {
  mfaEnrolmentRequired?: true;
  mfaGraceUntil?: string;
}

/** Accepts either a TOTP code or a recovery code. */
export declare namespace LoginMfa {
  export interface Request {
    body: {
      challengeToken: string;
      code: string;
      deviceId?: string;
      rememberMe?: boolean;
      trustDevice?: boolean;
    };
  }

  export type Response = Login.Response;
}

/**
 * /access-token - Exchange a refresh cookie for an access token
 */
export declare namespace AccessTokenExchange {
  export interface Request {
    body?: {};
  }

  export interface Response {
    data: {
      token: string;
    };
    errors?: errors.ApplicationError | errors.UnauthorizedError;
  }
}

/**
 * /registration-info - Get the info via a registration token
 */
export declare namespace RegistrationInfo {
  export interface Request {
    query: {
      registrationToken: string;
    };
  }

  export interface Response {
    data: {
      email?: string;
      firstname?: string;
      lastname?: string;
    };
    errors?: errors.ApplicationError | errors.ValidationError<'Invalid registrationToken'>;
  }
}

/**
 * /register - Register an admin user
 */
export declare namespace Register {
  export interface Request {
    body: {
      registrationToken: string;
      userInfo: Pick<AdminUser, 'firstname' | 'lastname' | 'email' | 'password'>;
      deviceId?: string;
      rememberMe?: boolean;
    };
  }

  export interface Response {
    data: {
      token: string;
      accessToken?: string;
      user: Omit<SanitizedAdminUser, 'permissions'>;
    } & MfaEnrolmentRequiredFields;
    errors?: errors.ApplicationError | errors.YupValidationError;
  }
}

/**
 * /register-admin - Register an admin user
 */
export declare namespace RegisterAdmin {
  export interface Request {
    body: Pick<AdminUser, 'email' | 'firstname' | 'lastname' | 'password'> & {
      deviceId?: string;
      rememberMe?: boolean;
    };
  }

  export interface Response {
    data: {
      token: string;
      accessToken?: string;
      user: Omit<SanitizedAdminUser, 'permissions'>;
    } & MfaEnrolmentRequiredFields;
    errors?: errors.ApplicationError | errors.YupValidationError;
  }
}

/**
 * /forgot-password - Send a password reset email
 */
export declare namespace ForgotPassword {
  export interface Request {
    body: {
      email: string;
    };
  }
  export interface Response {}
}

/**
 * /reset-password - Reset a password
 */
export declare namespace ResetPassword {
  export interface Request {
    body: {
      resetPasswordToken: string;
      password: string;
    };
  }
  export interface Response {
    data: {
      token: string;
      user: Omit<SanitizedAdminUser, 'permissions'>;
    } & MfaEnrolmentRequiredFields;
  }
}

/**
 * What `POST /reset-password` answers: a session, or a second-factor challenge for an enrolled
 * account. Narrow on `'mfaRequired' in data`.
 *
 * @experimental Behind the `unstableAdminMfa` future flag.
 */
export type ResetPasswordOrMfaChallenge =
  ResetPassword.Response['data'] | MfaChallengeResponse['data'];

/**
 * /logout - Log out an admin user
 */
export declare namespace Logout {
  export interface Request {
    query: {};
    body: {
      deviceId?: string;
    };
  }
  export interface Response {
    data: {};
  }
}
