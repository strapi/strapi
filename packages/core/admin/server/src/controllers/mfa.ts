import type { Context } from 'koa';
import { errors } from '@strapi/utils';
import { getService } from '../utils';
import {
  validateEmptyBody,
  validateMfaCodeInput,
  validateMfaNoticesSeenInput,
  validateReauthInput,
  validateRegisterPasskeyInput,
  validateRemovePasskeyInput,
} from '../validation/authentication/mfa';
import {
  getSessionManager,
  buildSessionMetadataFromContext,
  MFA_TRUST_COOKIE_NAME,
  clearTrustCookie,
} from '../../../shared/utils/session-auth';
import { hasSuperAdminRole } from '../domain/user';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';
import { PASSKEYS_DISABLED, PASSKEY_NEEDS_ENROLMENT } from '../services/mfa-passkeys';

import type { AdminUser } from '../../../shared/contracts/shared';
import type {
  Me,
  Enrol,
  VerifyEnrolment,
  RegenerateRecoveryCodes,
  Notices,
  RecentEvents,
  MarkNoticesSeen,
  ListTrustedDevices,
  RevokeTrustedDevice,
  ListUserTrustedDevices,
  ListPasskeys,
  PasskeyRegistrationOptions,
  RegisterPasskey,
  DeletePasskey,
  ListUserPasskeys,
  Reauth,
  ReauthOptions,
  StepUpAction,
} from '../../../shared/contracts/mfa';

/** Every route carries `admin::isMfaEnabled`, which 404s before any handler runs, and
 * `admin::isSessionAuthenticated`, which refuses an admin API token: a step-up proves an
 * interactive login, and a token is not one. */
const mfaService = () => getService('mfa');

const { ForbiddenError, ValidationError } = errors;

type MfaService = ReturnType<typeof mfaService>;

/** Run *before* the step-up is checked, so no token is spent on a request that can never succeed.
 * A passkey is added to an enrolled account, never as its first factor, hence the enrolment check. */
const assertPasskeyRegistrationAllowed = async (mfa: MfaService, userId: string): Promise<void> => {
  if (!(await mfa.passkeySettings()).enabled) {
    throw new ValidationError(PASSKEYS_DISABLED);
  }
  if (!(await mfa.isEnrolled(userId))) {
    throw new ValidationError(PASSKEY_NEEDS_ENROLMENT);
  }
};

/** Before the step-up, for the actions that only make sense on an account with a factor. */
const assertEnrolled = async (mfa: MfaService, userId: string): Promise<void> => {
  if (!(await mfa.isEnrolled(userId))) {
    throw new ValidationError('Two-factor authentication is not enabled for your account');
  }
};

const currentSessionIdOf = (ctx: Context) => (ctx.state.session as { id?: string } | undefined)?.id;

/** `/mfa/disable`'s refusal, shared by every path that can remove an account's last factor. */
const assertMayRemoveLastFactor = async (mfa: MfaService, user: AdminUser): Promise<void> => {
  if (await mfa.isMfaRequiredFor(user)) {
    throw new errors.PolicyError(
      'Two-factor authentication is required for your account and cannot be disabled.',
      { code: MFA_ERROR_CODES.REQUIRED }
    );
  }
};

type SessionManager = NonNullable<ReturnType<typeof getSessionManager>>;

/**
 * Signs out every device of `userId` but the caller's, for when the account's last factor goes and
 * when an authenticator is set up or replaced.
 *
 * By *device*, not by session row. `listSessions` returns only active rows, but a rotation leaves
 * the superseded row behind with its original `expiresAt`, and the auth strategy's
 * `isSessionActive` does not consult status -- so evicting only the active row would leave another
 * device's pre-rotation access token working until it expired on its own.
 * `invalidateRefreshToken(userId, deviceId)` deletes every row for the device instead.
 *
 * If `ctx.state.session` is absent or no longer in `listSessions`, fail closed and evict every
 * device rather than guess which is the caller's.
 */
const evictOtherDevices = async (
  ctx: Context,
  sessionManager: SessionManager,
  userId: string
): Promise<void> => {
  const currentSessionId = currentSessionIdOf(ctx);
  const sessions = currentSessionId ? await sessionManager('admin').listSessions(userId) : [];
  const currentSession = sessions.find((session) => session.sessionId === currentSessionId);

  if (currentSession?.deviceId) {
    const otherDeviceIds = new Set(
      sessions
        .filter((session) => session.deviceId !== currentSession.deviceId)
        .map((session) => session.deviceId)
    );

    await Promise.all(
      Array.from(otherDeviceIds)
        .filter((deviceId): deviceId is string => Boolean(deviceId))
        .map((deviceId) => sessionManager('admin').invalidateRefreshToken(userId, deviceId))
    );
  } else {
    await sessionManager('admin').invalidateRefreshToken(userId);
  }
};

/** What a request that removed the account's last factor records: exactly what `/mfa/disable`
 * records, after the same eviction. */
const finishLastFactorRemoval = async (
  ctx: Context,
  mfa: MfaService,
  sessionManager: SessionManager,
  userId: string
): Promise<void> => {
  await evictOtherDevices(ctx, sessionManager, userId);
  // After the eviction, as `resetUser` does: a failed event write must not leave the factor off
  // with the other devices still signed in.
  await mfa.recordEvent(userId, 'disabled', buildSessionMetadataFromContext(ctx));
  mfa.notify(userId, 'disabled');
};

/** The body checks of a step-up request, then the token spent: in that order, so a malformed
 * request does not burn the token. */
const spendStepUp = async (
  ctx: Context,
  mfa: MfaService,
  action: StepUpAction,
  options: { subjectId?: AdminUser['id'] } = {}
): Promise<void> => {
  await validateEmptyBody(ctx.request.body ?? {});
  await mfa.consumeStepUp(ctx, action, options);
};

/**
 * The gate every administrator action that lowers *another* user's protection shares (reset,
 * unlock, removing their passkeys). Run after the target is known and before anything is changed:
 *
 * - Only a super admin may do it to a super admin. `admin::users.update` alone would otherwise
 *   let a lesser administrator strip a super admin's second factor and hand that account a fresh,
 *   password-only grace window.
 * - The acting administrator spends a step-up naming the target, so a stolen administrator
 *   session is not enough on its own. An administrator with no local password steps up with a
 *   recent login.
 */
const authorizeActionOnUser = async (
  ctx: Context,
  mfa: MfaService,
  target: AdminUser,
  action: StepUpAction
): Promise<void> => {
  const actor = ctx.state.user as AdminUser;
  if (hasSuperAdminRole(target) && !hasSuperAdminRole(actor)) {
    // A `PolicyError`, not a bare `ForbiddenError`: the route's authorize step turns those into a
    // 403 without the code the admin panel reads
    throw new errors.PolicyError(
      'Only a super admin can change the two-factor settings of a super admin',
      {
        code: MFA_ERROR_CODES.SUPER_ADMIN_TARGET,
      }
    );
  }

  await spendStepUp(ctx, mfa, action, { subjectId: target.id });
};

/** `ctx.state.session` names the session row; the step-up binds to its login family. */
const currentFamilyId = async (ctx: Context, mfa: MfaService): Promise<string> => {
  const family = await mfa.sessionFamily(currentSessionIdOf(ctx));
  if (!family) {
    throw new ForbiddenError('A step-up needs an interactive admin session');
  }
  return family.familyId;
};

export default {
  async me(ctx: Context) {
    const mfa = mfaService();

    const user = ctx.state.user as AdminUser;
    const userId = String(user.id);
    const enrolled = await mfa.isEnrolled(userId);
    const summary = await mfa.summariseUser(user.id);
    const passkeysUsable = await mfa.passkeysUsable();
    const totp = enrolled && (await mfa.hasActiveTotp(userId));
    const { reauthMethods, recentLoginUntil } = await mfa.describeStepUp(ctx);

    // The secret and otpauth URI are returned only by /mfa/enrol, once, and never again.
    ctx.body = {
      data: {
        enabled: enrolled,
        // When the earliest active factor was activated
        enabledAt: enrolled && summary.enabledAt ? summary.enabledAt.toISOString() : null,
        recoveryCodesRemaining: enrolled ? await mfa.countUnusedRecoveryCodes(userId) : 0,
        codesAcknowledged: enrolled ? await mfa.areCodesAcknowledged(userId) : false,
        required: await mfa.isMfaRequiredFor(user),
        graceUntil: summary.graceUntil ? summary.graceUntil.toISOString() : null,
        trustedDevicesEnabled: (await mfa.trustedDeviceSettings()).enabled,
        // Not the org policy alone: an IP-literal `admin.absoluteUrl` (the default production shape)
        // would otherwise advertise a section whose "Add a passkey" button cannot work.
        passkeysEnabled: passkeysUsable,
        // `ctx.state.user` is the raw row, so `password` is present whenever the account has one
        hasLocalPassword: Boolean(user.password),
        reauthMethods,
        recentLoginUntil,
        factors: {
          // `enabledAt` is the account's, which a replacement keeps: the app's own row has it too
          totp: totp
            ? { enabledAt: summary.enabledAt ? summary.enabledAt.toISOString() : null }
            : null,
          passkeys: summary.factors.passkeys,
          passkeysUsable,
        },
      },
    } satisfies Me.Response;
  },

  /**
   * `POST /mfa/reauth/options`: the WebAuthn options of a passkey step-up, on a challenge bound to
   * the caller's login. Evaluates no factor, so it charges no attempt; the account's throttle is
   * still checked.
   */
  async reauthOptions(ctx: Context) {
    const mfa = mfaService();

    await validateEmptyBody(ctx.request.body ?? {});
    const familyId = await currentFamilyId(ctx, mfa);

    ctx.body = {
      data: await mfa.reauthenticationOptions(String(ctx.state.user.id), familyId),
    } satisfies ReauthOptions.Response;
  },

  /**
   * `POST /mfa/reauth`: proves the caller is still the account holder, by the method the account is
   * allowed, and returns a single-use step-up token for one action.
   */
  async reauth(ctx: Context) {
    const mfa = mfaService();

    await validateReauthInput(ctx.request.body ?? {});
    const body = ctx.request.body as Reauth.Request['body'];

    ctx.body = { data: await mfa.issueStepUp(ctx, body) } satisfies Reauth.Response;
  },

  /**
   * Step-up `mfa.enrol`. An account with no factor steps up with its password; replacing the
   * authenticator, or adding one beside a passkey, takes a second factor (the step-up's method
   * matrix).
   */
  async enrol(ctx: Context) {
    const mfa = mfaService();
    const userId = String(ctx.state.user.id);

    await mfa.assertEnrolmentPossible(userId);
    await spendStepUp(ctx, mfa, 'mfa.enrol');

    const { secret, otpauthUri } = await mfa.beginEnrolment(userId);
    ctx.body = { data: { secret, otpauthUri } } satisfies Enrol.Response;
  },

  /**
   * Activates the pending authenticator, then signs out every other device of the account: a
   * session that predates the account's second factor (or its replacement) must not outlive it.
   * The caller's own device stays signed in. Adding a passkey does not do this.
   */
  async verifyEnrolment(ctx: Context) {
    const mfa = mfaService();

    // Before the code is checked, as for disable: the eviction is part of the change, so a
    // deployment that cannot evict must not activate the authenticator and then fail.
    const sessionManager = getSessionManager();
    if (!sessionManager) {
      return ctx.internalServerError();
    }

    await validateMfaCodeInput(ctx.request.body ?? {});
    const { code } = ctx.request.body as VerifyEnrolment.Request['body'];
    const userId = String(ctx.state.user.id);

    const { recoveryCodes, replaced } = await mfa.completeEnrolment(userId, code);
    await evictOtherDevices(ctx, sessionManager, userId);
    const event = replaced ? 'authenticator_replaced' : 'enabled';
    // A first enrolment is recorded already seen: the user just did it, and every other login
    // learns of it anyway, by the email and by being asked for a code at its next login. Raising
    // it as a security notice after every login only taught people to ignore the notice. A
    // replaced authenticator stays a notice: it is the step an attacker holding the session takes.
    await mfa.recordEvent(userId, event, buildSessionMetadataFromContext(ctx), {
      seen: event === 'enabled',
    });
    mfa.notify(userId, event);

    ctx.body = { data: { recoveryCodes, replaced } } satisfies VerifyEnrolment.Response;
  },

  async regenerateRecoveryCodes(ctx: Context) {
    const mfa = mfaService();

    const userId = String(ctx.state.user.id);

    await assertEnrolled(mfa, userId);
    await spendStepUp(ctx, mfa, 'mfa.recovery-codes.regenerate');
    const recoveryCodes = await mfa.issueRecoveryCodes(userId);
    // Its own row rather than the `recovery_codes_issued` marker that `issueRecoveryCodes` writes:
    // the marker's `seenAt` is the acknowledgement, so it can never double as a notice. Enrolment
    // issues codes too, but records `enabled`/`authenticator_replaced` instead of this.
    await mfa.recordEvent(userId, 'recovery_codes_regenerated');
    // Announced on the hub so the EE audit log records it. Not emailed: see `EMAILED_NOTICES`.
    mfa.notify(userId, 'recovery_codes_regenerated');

    ctx.body = { data: { recoveryCodes } } satisfies RegenerateRecoveryCodes.Response;
  },

  async acknowledgeRecoveryCodes(ctx: Context) {
    const mfa = mfaService();

    await mfa.acknowledgeCodes(String(ctx.state.user.id));
    ctx.status = 204;
  },

  async disable(ctx: Context) {
    const mfa = mfaService();

    // Before the step-up: eviction is not optional for a disable, so a deployment that cannot evict
    // must not spend a token, let alone disable, and then fail on the step that matters.
    const sessionManager = getSessionManager();
    if (!sessionManager) {
      return ctx.internalServerError();
    }

    // The profile hides the button; this refusal is what makes that more than cosmetic.
    await assertMayRemoveLastFactor(mfa, ctx.state.user as AdminUser);

    const userId = String(ctx.state.user.id);
    await assertEnrolled(mfa, userId);

    // Session authority alone is not enough: the session may be the thing that was taken.
    await spendStepUp(ctx, mfa, 'mfa.disable');
    await mfa.disable(userId);
    await finishLastFactorRemoval(ctx, mfa, sessionManager, userId);

    ctx.status = 204;
  },

  /**
   * Removes the authenticator app and keeps the passkeys. When the app is the account's last
   * factor this is `/mfa/disable`, refusal and eviction included. Step-up `mfa.totp.remove`.
   */
  async removeTotp(ctx: Context) {
    const mfa = mfaService();

    const sessionManager = getSessionManager();
    if (!sessionManager) {
      return ctx.internalServerError();
    }

    const user = ctx.state.user as AdminUser;
    const userId = String(user.id);

    // Before anything is spent, as for disable: only the last factor going is a disable. The
    // service decides again inside its transaction, where a concurrent removal cannot slip past.
    const required = await mfa.isMfaRequiredFor(user);
    if (required && (await mfa.isTotpLastFactor(userId))) {
      await assertMayRemoveLastFactor(mfa, user);
    }
    await mfa.assertTotpRemovable(userId);

    await spendStepUp(ctx, mfa, 'mfa.totp.remove');
    const { lastFactor } = await mfa.removeTotp(userId, { required });

    if (lastFactor) {
      await finishLastFactorRemoval(ctx, mfa, sessionManager, userId);
    } else {
      await mfa.recordEvent(userId, 'authenticator_removed', buildSessionMetadataFromContext(ctx));
      mfa.notify(userId, 'authenticator_removed');
    }

    ctx.status = 204;
  },

  async notices(ctx: Context) {
    const mfa = mfaService();

    ctx.body = {
      data: await mfa.unseenEvents(String(ctx.state.user.id), currentSessionIdOf(ctx)),
    } satisfies Notices.Response;
  },

  async recentEvents(ctx: Context) {
    const mfa = mfaService();

    ctx.body = {
      data: await mfa.recentEvents(String(ctx.state.user.id), currentSessionIdOf(ctx)),
    } satisfies RecentEvents.Response;
  },

  async markNoticesSeen(ctx: Context) {
    const mfa = mfaService();

    await validateMfaNoticesSeenInput(ctx.request.body ?? {});
    const { ids } = ctx.request.body as MarkNoticesSeen.Request['body'];

    await mfa.markEventsSeen(String(ctx.state.user.id), ids, currentSessionIdOf(ctx));
    ctx.status = 204;
  },

  /** 404 unknown user, 400 not locked. */
  async unlockUser(ctx: Context) {
    const mfa = mfaService();

    const { id } = ctx.params as { id: string };
    const target = await getService('user').findOne(id);
    if (!target) {
      return ctx.notFound('User does not exist');
    }

    await authorizeActionOnUser(ctx, mfa, target, 'mfa.users.unlock');

    const unlocked = await mfa.unlock(String(target.id), { byUserId: String(ctx.state.user.id) });
    if (!unlocked) {
      return ctx.badRequest('This account is not locked');
    }

    ctx.status = 204;
  },

  /**
   * The way back in for a user who lost their authenticator and spent their recovery codes;
   * without it the account is only recoverable from a shell, which a Cloud customer has not got.
   * 204 whether or not the target was enrolled: an account with no second factor already satisfies
   * the intent.
   */
  async resetUser(ctx: Context) {
    const mfa = mfaService();

    const { id } = ctx.params as { id: string };
    const target = await getService('user').findOne(id);
    if (!target) {
      return ctx.notFound('User does not exist');
    }

    // Administrator recovery, for *another* account. Turned on yourself it is a cheaper
    // `/mfa/disable`: no second factor, and no `isMfaRequiredFor` refusal. Under
    // `mode: 'required'` that is an escape hatch -- `disable()` leaves `graceUntil` null, so the
    // next login stamps a fresh grace and the holder has the full window of password-only access
    // again, repeatable. It also lets a stolen session strip the factor that session should have
    // needed. Anyone entitled to drop their own factor can do it through `/mfa/disable`, which
    // takes a second factor.
    if (String(target.id) === String(ctx.state.user.id)) {
      throw new ValidationError(
        'Use the two-factor settings in your profile to remove your own authenticator.'
      );
    }

    await authorizeActionOnUser(ctx, mfa, target, 'mfa.users.reset');

    await mfa.resetUser(String(target.id), { byUserId: String(ctx.state.user.id) });

    ctx.status = 204;
  },

  /** The service hashes the presented cookie to mark the current row; the hash never reaches the
   * response. */
  async listTrustedDevices(ctx: Context) {
    const mfa = mfaService();

    ctx.body = {
      data: await mfa.listTrustedDevices(
        String(ctx.state.user.id),
        ctx.cookies.get(MFA_TRUST_COOKIE_NAME)
      ),
    } satisfies ListTrustedDevices.Response;
  },

  async revokeTrustedDevice(ctx: Context) {
    const mfa = mfaService();

    // A non-integer id is a 500 on Postgres, not a miss.
    const { id } = ctx.params as RevokeTrustedDevice.Params;
    if (!/^\d+$/.test(id)) {
      return ctx.notFound('Trusted device not found');
    }

    const result = await mfa.revokeTrustedDevice(
      String(ctx.state.user.id),
      id,
      ctx.cookies.get(MFA_TRUST_COOKIE_NAME)
    );
    if (!result.revoked) {
      return ctx.notFound('Trusted device not found');
    }
    if (result.current) {
      clearTrustCookie(ctx);
    }

    ctx.status = 204;
  },

  async revokeAllTrustedDevices(ctx: Context) {
    const mfa = mfaService();

    await mfa.revokeAllTrustedDevices(String(ctx.state.user.id));
    // Unconditionally: whatever cookie this browser holds no longer matches a row.
    clearTrustCookie(ctx);

    ctx.status = 204;
  },

  /** `current` is meaningless when looking at another user's browsers, so it is stripped. */
  async listUserTrustedDevices(ctx: Context) {
    const mfa = mfaService();

    const { id } = ctx.params as { id: string };
    const target = await getService('user').findOne(id);
    if (!target) {
      return ctx.notFound('User does not exist');
    }

    const devices = await mfa.listTrustedDevices(String(target.id));
    ctx.body = {
      data: devices.map(({ id: rowId, deviceName, createdAt, expiresAt, lastUsedAt }) => ({
        id: rowId,
        deviceName,
        createdAt,
        expiresAt,
        lastUsedAt,
      })),
    } satisfies ListUserTrustedDevices.Response;
  },

  /** Security-positive, unlike a reset: it forces the second factor back on, so it is not an
   * escalation path. */
  async revokeUserTrustedDevices(ctx: Context) {
    const mfa = mfaService();

    const { id } = ctx.params as { id: string };
    const target = await getService('user').findOne(id);
    if (!target) {
      return ctx.notFound('User does not exist');
    }

    await mfa.revokeAllTrustedDevices(String(target.id), {
      byUserId: String(ctx.state.user.id),
    });

    ctx.status = 204;
  },

  /**
   * Checks the step-up `mfa.passkeys.add` without spending it: the new credential satisfies every
   * future challenge on its own, so a stolen session alone must not be enough to add one. The
   * token is spent by `registerPasskey`, so a cancelled browser prompt costs nothing and can be
   * retried while the token lives.
   */
  async passkeyRegistrationOptions(ctx: Context) {
    const mfa = mfaService();

    const userId = String(ctx.state.user.id);
    await assertPasskeyRegistrationAllowed(mfa, userId);

    await validateEmptyBody(ctx.request.body ?? {});
    await mfa.peekStepUp(ctx, 'mfa.passkeys.add');

    const options = await mfa.passkeyRegistrationOptions(userId);

    ctx.body = { data: options } satisfies PasskeyRegistrationOptions.Response;
  },

  /** Spends the step-up the options route checked. The ceremony itself is single-use. */
  async registerPasskey(ctx: Context) {
    const mfa = mfaService();

    const userId = String(ctx.state.user.id);
    await assertPasskeyRegistrationAllowed(mfa, userId);

    await validateRegisterPasskeyInput(ctx.request.body ?? {});
    const { name, registration } = ctx.request.body as RegisterPasskey.Request['body'];
    await mfa.consumeStepUp(ctx, 'mfa.passkeys.add');

    ctx.body = {
      data: await mfa.registerPasskey(userId, name.trim(), registration),
    } satisfies RegisterPasskey.Response;
  },

  /** The caller's own passkeys. Empty while the policy is off (see the service). */
  async listPasskeys(ctx: Context) {
    const mfa = mfaService();

    ctx.body = {
      data: await mfa.listPasskeys(String(ctx.state.user.id)),
    } satisfies ListPasskeys.Response;
  },

  /** Works even when the policy is off: removing a credential is never the dangerous direction. */
  async deletePasskey(ctx: Context) {
    const mfa = mfaService();

    // The schema carries the same digits-only guard `revokeTrustedDevice` applies inline -- a
    // non-integer id is a 500 on Postgres, not a miss.
    await validateRemovePasskeyInput(ctx.request.body ?? {});
    const { id } = ctx.request.body as DeletePasskey.Request['body'];
    const user = ctx.state.user as AdminUser;
    const userId = String(user.id);

    // The last factor going is a disable, refusal and eviction included, checked before anything
    // is spent. The service decides again inside its transaction, where a concurrent removal
    // cannot slip past.
    const required = await mfa.isMfaRequiredFor(user);
    if (await mfa.isPasskeyLastFactor(userId)) {
      if (!getSessionManager()) {
        return ctx.internalServerError();
      }
      await assertMayRemoveLastFactor(mfa, user);
    }

    // Registering a credential takes a step-up; removing one takes the same. Otherwise a stolen
    // session can strip the holder's hardware keys, a factor they may need when their phone is not
    // to hand.
    await mfa.consumeStepUp(ctx, 'mfa.passkeys.remove');

    const { deleted, lastFactor } = await mfa.deletePasskey(userId, id, { required });
    if (!deleted) {
      return ctx.notFound('Passkey not found');
    }
    const sessionManager = getSessionManager();
    if (lastFactor && sessionManager) {
      await finishLastFactorRemoval(ctx, mfa, sessionManager, userId);
    }

    ctx.status = 204;
  },

  /**
   * An administrator's view of another user's passkeys (route permission `admin::users.read`):
   * a count only, of the stored rows whatever the policy says. The user edit page needs a number,
   * not an inventory of somebody's hardware.
   */
  async listUserPasskeys(ctx: Context) {
    const mfa = mfaService();

    const { id } = ctx.params as { id: string };
    const target = await getService('user').findOne(id);
    if (!target) {
      return ctx.notFound('User does not exist');
    }

    ctx.body = {
      data: { count: await mfa.countStoredPasskeys(String(target.id)) },
    } satisfies ListUserPasskeys.Response;
  },

  /**
   * Administrator removal (route permission `admin::users.update`, the permission that already
   * lets an administrator reset another user's second factor -- so this is not an escalation).
   * `clearPasskeys` is deliberately silent, so the event and the notice are recorded here; the
   * owner's own `deletePasskey` records its own inside the service because only it sees the row's
   * name. Recorded only when something was actually removed, so an administrator acting on an
   * empty list leaves no notice behind, matching `revokeUserTrustedDevices`.
   */
  async deleteUserPasskeys(ctx: Context) {
    const mfa = mfaService();

    const { id } = ctx.params as { id: string };
    const target = await getService('user').findOne(id);
    if (!target) {
      return ctx.notFound('User does not exist');
    }

    // Removing the last factor signs the user out everywhere, so a deployment that cannot must
    // refuse before anything is removed, as `disable` does
    const sessionManager = getSessionManager();
    if (!sessionManager) {
      return ctx.internalServerError();
    }

    // Administrator recovery for *another* account, for the reason `resetUser` gives: on yourself
    // it would remove a factor with no code and no `MFA_REQUIRED` refusal.
    if (String(target.id) === String(ctx.state.user.id)) {
      throw new ValidationError(
        'Use the two-factor settings in your profile to remove your own passkeys.'
      );
    }

    await authorizeActionOnUser(ctx, mfa, target, 'mfa.users.passkeys.remove');

    const targetId = String(target.id);
    const byUserId = String(ctx.state.user.id);
    // When the passkeys were the user's last factor, their recovery codes and trusted devices go too
    const { count, lastFactor } = await mfa.clearPasskeys(targetId);

    if (lastFactor) {
      // The user is left with no factor, as by a reset, so it ends as `resetUser` does: every
      // session signed out, then the `disabled` event and its notice.
      await sessionManager('admin').invalidateRefreshToken(targetId);
      await mfa.recordEvent(targetId, 'disabled', { byUserId });
      mfa.notify(targetId, 'disabled', { byUserId });
    }

    if (count > 0) {
      await mfa.recordEvent(targetId, 'passkey_removed', { byUserId, count });
      mfa.notify(targetId, 'passkey_removed', { byUserId, count });
    }

    ctx.status = 204;
  },
};
