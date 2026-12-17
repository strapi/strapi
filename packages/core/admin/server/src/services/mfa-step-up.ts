import crypto from 'node:crypto';
import type { Context } from 'koa';
import { errors } from '@strapi/utils';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { Core, Data } from '@strapi/types';

import {
  RECENT_LOGIN_SECONDS,
  REAUTH_HEADER,
  STEP_UP_TTL_SECONDS,
  SUBJECT_STEP_UP_ACTIONS,
  type Reauth,
  type ReauthMethod,
  type StepUpAction,
} from '../../../shared/contracts/mfa';
import type { AdminSessionFamily } from '../../../shared/utils/session-auth';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';
import { MFA_REAUTH_EVENT } from '../audit-logs/mfa';
import { createMfaQuery } from '../mfa/query';
import { STEP_UP_UID } from '../mfa/models';
import { getCallingAdminToken } from './permission/ceiling-requester';
import { sha256Hex } from '../utils/hash';

export { STEP_UP_UID };

/**
 * A refusal that carries a code is a `PolicyError`: the route's authorize step turns any other
 * `ForbiddenError` thrown below it into a bare 403, dropping the code the admin panel reads.
 */
const { ForbiddenError, PolicyError, ValidationError } = errors;

/** The hub event a step-up emits, for the EE audit log. No notice row: a step-up changes nothing. */
export const REAUTH_EVENT = MFA_REAUTH_EVENT;

const TOKEN_BYTES = 32;

export type StepUpCredential = Reauth.Request['body'];

export interface StepUpUser {
  id: Data.ID;
  password?: string | null;
}

/** What decides an enrolled account's step-up methods, when the caller has read it already. */
export interface StepUpFacts {
  enrolled: boolean;
  totp: boolean;
  recoveryCodes: number;
  /** Zero while the passkey policy is off, as `countUsablePasskeys` counts. */
  usablePasskeys: number;
  passkeysUsable: boolean;
}

export interface StepUpDeps {
  strapi: Core.Strapi;
  isEnrolled: (userId: string) => Promise<boolean>;
  hasActiveTotp: (userId: string) => Promise<boolean>;
  countUnusedRecoveryCodes: (userId: string) => Promise<number>;
  /** The passkeys the account could use in a ceremony now: zero while the policy is off. */
  countUsablePasskeys: (userId: string) => Promise<number>;
  passkeysUsable: () => Promise<boolean>;
  /** Throws on a wrong code, charging the account's attempt counter. */
  assertFactor: (userId: string, code: string, only: 'totp' | 'recovery') => Promise<void>;
  /** Throws on a wrong password. Charges no attempt: the route limiter bounds passwords. */
  assertPassword: (user: { password?: string | null }, password: string) => Promise<void>;
  verifyReauthAssertion: (
    userId: string,
    familyId: string,
    challengeToken: string,
    assertion: AuthenticationResponseJSON
  ) => Promise<void>;
  sessionFamily: (sessionId?: string) => Promise<AdminSessionFamily | null>;
  /** A detached hub emit, tracked for shutdown like the notices. */
  announce: (event: string, payload: Record<string, unknown>) => void;
}

const reauthRequired = () =>
  new ValidationError('This action needs a step-up re-authentication', {
    code: MFA_ERROR_CODES.REAUTH_REQUIRED,
  });

const reauthInvalid = () =>
  new PolicyError('The step-up token is expired, already used, or not valid for this action', {
    code: MFA_ERROR_CODES.REAUTH_INVALID,
  });

/** The stored form of a subject: a user id as a string, or null for an action on oneself. */
const subjectOf = (subjectId: Data.ID | null | undefined): string | null =>
  subjectId === undefined || subjectId === null ? null : String(subjectId);

/**
 * Step-up re-authentication: `POST /mfa/reauth` proves the caller is still the account holder and
 * returns a short-lived token, and each sensitive endpoint spends one instead of taking a password
 * and a code in its body.
 *
 * A token is 32 random bytes; only its sha256 is stored. It is bound to the user, the login family
 * (not the session row, which a refresh rotates), the action and, for an action on another user,
 * that user. It lives `STEP_UP_TTL_SECONDS` and is spent by one conditional DELETE whose affected
 * row count is the decision, so two requests cannot both spend it.
 *
 * Which proof is accepted depends on the account, never on the caller's choice (`reauthMethods`):
 *  - an account with an active factor: a second factor only (TOTP, recovery code or passkey). A
 *    password-only step-up would be exactly the stolen session plus a phished password the step-up
 *    exists to stop;
 *  - no factor and a local password: the password;
 *  - neither: a login that began under `RECENT_LOGIN_SECONDS` ago, the identity provider having
 *    just authenticated it. Anything older signs in again.
 */
export const createStepUp = (deps: StepUpDeps) => {
  const { strapi } = deps;
  const query = () => createMfaQuery(strapi)(STEP_UP_UID);

  const loadUser = async (userId: Data.ID): Promise<StepUpUser> => {
    const user = await strapi.db
      .query('admin::user')
      .findOne({ where: { id: userId }, select: ['id', 'password'] });
    if (!user) {
      throw new ValidationError('User not found');
    }
    return user as StepUpUser;
  };

  /** The methods an account can step up with now, in the order the UI offers them. `facts`, when
   * the caller already read them, saves reading the account's factors again. */
  const reauthMethods = async (
    user: StepUpUser,
    family: AdminSessionFamily | null,
    facts?: StepUpFacts
  ): Promise<ReauthMethod[]> => {
    const userId = String(user.id);

    if (facts ? facts.enrolled : await deps.isEnrolled(userId)) {
      const [totp, codes, passkeys] = facts
        ? [facts.totp, facts.recoveryCodes, facts.usablePasskeys]
        : await Promise.all([
            deps.hasActiveTotp(userId),
            deps.countUnusedRecoveryCodes(userId),
            deps.countUsablePasskeys(userId),
          ]);
      const methods: ReauthMethod[] = [];
      if (passkeys > 0 && (facts ? facts.passkeysUsable : await deps.passkeysUsable())) {
        methods.push('passkey');
      }
      if (totp) methods.push('totp');
      if (codes > 0) methods.push('recovery');
      return methods;
    }

    if (user.password) {
      return ['password'];
    }

    return recentLoginUntil(user, family) ? ['recent-login'] : [];
  };

  /** Until when the login counts as recent, for an account whose only method is `recent-login`. */
  const recentLoginUntil = (user: StepUpUser, family: AdminSessionFamily | null): Date | null => {
    if (user.password || !family) {
      return null;
    }
    const until = new Date(family.startedAt.getTime() + RECENT_LOGIN_SECONDS * 1000);
    return until > new Date() ? until : null;
  };

  /** The login family behind the request's session. An admin API token has none: it is not an
   * interactive login, so it can neither obtain nor spend a step-up. */
  const familyOf = async (ctx: Context): Promise<AdminSessionFamily | null> => {
    if (getCallingAdminToken(ctx) !== null) {
      return null;
    }
    const sessionId = (ctx.state.session as { id?: string } | undefined)?.id;
    return deps.sessionFamily(sessionId);
  };

  /**
   * What `/mfa/me` reports, for the account behind `ctx`. `known` carries what the caller already
   * read: the account row (its password decides the method) and its factors.
   */
  const describe = async (
    ctx: Context,
    known: { user?: StepUpUser; facts?: StepUpFacts } = {}
  ): Promise<{ reauthMethods: ReauthMethod[]; recentLoginUntil: string | null }> => {
    const user = known.user ?? (await loadUser((ctx.state.user as StepUpUser).id));
    const family = await familyOf(ctx);
    if (!family) {
      return { reauthMethods: [], recentLoginUntil: null };
    }
    const until = recentLoginUntil(user, family);
    return {
      reauthMethods: await reauthMethods(user, family, known.facts),
      recentLoginUntil: until ? until.toISOString() : null,
    };
  };

  const assertSubject = (action: StepUpAction, subjectId: string | null) => {
    const takesSubject = SUBJECT_STEP_UP_ACTIONS.includes(action);
    if (takesSubject && subjectId === null) {
      throw new ValidationError(`${action} needs the subjectId of the user it acts on`);
    }
    if (!takesSubject && subjectId !== null) {
      throw new ValidationError(`${action} does not take a subjectId`);
    }
  };

  /** Checks the proof the body carries, by the method the account is allowed. */
  const verify = async (
    user: StepUpUser,
    family: AdminSessionFamily,
    credential: StepUpCredential
  ): Promise<void> => {
    const userId = String(user.id);
    const allowed = await reauthMethods(user, family);

    if (
      credential.method === 'recent-login' &&
      !allowed.includes('recent-login') &&
      !user.password &&
      !(await deps.isEnrolled(userId))
    ) {
      throw new PolicyError('Sign in again to confirm this action', {
        code: MFA_ERROR_CODES.REAUTH_STALE_LOGIN,
      });
    }
    if (!allowed.includes(credential.method)) {
      throw new ValidationError('This account cannot confirm an action that way', {
        code: MFA_ERROR_CODES.REAUTH_METHOD_NOT_ALLOWED,
      });
    }

    switch (credential.method) {
      case 'totp':
      case 'recovery':
        await deps.assertFactor(userId, credential.code.trim(), credential.method);
        return;
      case 'password':
        await deps.assertPassword(user, credential.password);
        return;
      case 'passkey':
        await deps.verifyReauthAssertion(
          userId,
          family.familyId,
          credential.challengeToken,
          credential.assertion
        );
        return;
      case 'recent-login':
        // `reauthMethods` offered it, so the login is recent
        return;
      default:
        throw new ValidationError('Unknown step-up method');
    }
  };

  /** `POST /mfa/reauth`. Returns the raw token exactly once. */
  const issue = async (
    ctx: Context,
    credential: StepUpCredential
  ): Promise<{ reauthToken: string; expiresIn: number }> => {
    const family = await familyOf(ctx);
    if (!family) {
      throw new ForbiddenError('A step-up needs an interactive admin session');
    }

    const subjectId = subjectOf(credential.subjectId);
    assertSubject(credential.action, subjectId);

    const user = await loadUser((ctx.state.user as StepUpUser).id);
    await verify(user, family, credential);

    const reauthToken = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
    await query().create({
      data: {
        tokenHash: sha256Hex(reauthToken),
        userId: Number(user.id),
        familyId: family.familyId,
        action: credential.action,
        subjectId,
        method: credential.method,
        expiresAt: new Date(Date.now() + STEP_UP_TTL_SECONDS * 1000),
      },
    });

    deps.announce(REAUTH_EVENT, {
      userId: String(user.id),
      method: credential.method,
      action: credential.action,
      ...(subjectId !== null ? { subjectId } : {}),
    });

    return { reauthToken, expiresIn: STEP_UP_TTL_SECONDS };
  };

  /** The `where` that matches only the token this request may spend on this action. */
  const binding = async (
    ctx: Context,
    action: StepUpAction,
    options: { subjectId?: Data.ID | null }
  ) => {
    const token = ctx.get(REAUTH_HEADER);
    if (!token) {
      throw reauthRequired();
    }
    const family = await familyOf(ctx);
    const user = ctx.state.user as StepUpUser | undefined;
    if (!family || !user) {
      throw reauthInvalid();
    }
    return {
      tokenHash: sha256Hex(token),
      userId: Number(user.id),
      familyId: family.familyId,
      action,
      subjectId: subjectOf(options.subjectId),
      expiresAt: { $gt: new Date() },
    };
  };

  /**
   * Checks that the request carries a token it could spend on `action`, without spending it: the
   * passkey options route, so a cancelled browser prompt can be retried with the same token.
   * 400 `MFA_REAUTH_REQUIRED` without the header; 403 `MFA_REAUTH_INVALID` otherwise.
   */
  const peek = async (
    ctx: Context,
    action: StepUpAction,
    options: { subjectId?: Data.ID | null } = {}
  ): Promise<void> => {
    const where = await binding(ctx, action, options);
    if ((await query().count({ where })) !== 1) {
      throw reauthInvalid();
    }
  };

  /**
   * Spends the request's token on `action`. Call it after the body is validated and before any
   * side effect, so a malformed request does not burn the token and a refused one changes nothing.
   */
  const consume = async (
    ctx: Context,
    action: StepUpAction,
    options: { subjectId?: Data.ID | null } = {}
  ): Promise<void> => {
    const where = await binding(ctx, action, options);
    const { count } = await query().deleteMany({ where });
    if (count !== 1) {
      throw reauthInvalid();
    }
  };

  /** Housekeeping: an expired token is already refused on read. */
  const sweepExpiredStepUps = async (): Promise<number> => {
    const result = await query().deleteMany({ where: { expiresAt: { $lt: new Date() } } });
    return result?.count ?? 0;
  };

  return { describe, issue, peek, consume, sweepExpiredStepUps, familyOf };
};
