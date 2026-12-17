import crypto from 'node:crypto';
import { getDeviceName } from '@strapi/utils';
import type { Core, Data } from '@strapi/types';
import type { TrustedDevice } from '../../../shared/contracts/mfa';
import type { TrustedDeviceSettings } from '../../../shared/contracts/security-settings';
import type { MfaEventMetadata, MfaEventType } from './mfa';
import { createMfaQuery } from '../mfa/query';
import { isMfaFlagOn } from '../mfa/flag';
import { TRUSTED_DEVICE_UID } from '../mfa/models';

export { TRUSTED_DEVICE_UID };

/** Transiently eleven under concurrent grants; the next grant heals it. */
export const MAX_TRUSTED_DEVICES_PER_USER = 10;

const TRUST_TOKEN_BYTES = 32;
const DAY_MS = 24 * 60 * 60 * 1000;

export type TrustedDeviceNotice = 'device_trusted' | 'device_trust_revoked' | 'trusted_device_used';

export interface TrustedDeviceRow {
  id: Data.ID;
  userId: Data.ID;
  tokenHash: string;
  passwordBinding?: string | null;
  deviceId?: string | null;
  deviceName?: string | null;
  expiresAt: Date | string;
  lastUsedAt?: Date | string | null;
  createdAt: Date | string;
}

/** sha256, not bcrypt: 256 bits of CSPRNG output leave nothing for a slow hash to protect.
 * Recovery codes are bcrypted because those carry 50. */
export const hashTrustToken = (token: string): string =>
  crypto.createHash('sha256').update(token, 'utf8').digest('hex');

/** Domain separation: the binding key must never produce a value any other use of the secret does. */
const PASSWORD_BINDING_LABEL = 'strapi:admin:mfa:trusted-device:password-binding';

/**
 * Ties a trust to the password it was granted under: an HMAC-SHA256 of the stored password hash,
 * keyed with `admin.auth.secret`, so the row holds nothing a password could be checked against
 * offline. That secret is the key because every deployment that can sign an admin in has it (the
 * admin session tokens are signed with it); the encryption key is optional and a passkey-only
 * account never needs it. Rotating the secret therefore ends every trust, as it ends every session.
 * An account with no local password binds to the empty string, which a later password then breaks.
 *
 * A trust granted before this was keyed (a plain sha256) never matches, so it is deleted the first
 * time it is presented and the user is asked for a code and may trust the device again.
 */
export const passwordBindingOf = (
  secret: string,
  passwordHash: string | null | undefined
): string =>
  crypto
    .createHmac('sha256', secret)
    .update(`${PASSWORD_BINDING_LABEL}\0`, 'utf8')
    .update(passwordHash ?? '', 'utf8')
    .digest('hex');

const bindingMatches = (stored: string | null | undefined, current: string): boolean =>
  typeof stored === 'string' &&
  stored.length === current.length &&
  crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(current));

/** The stored expiry is the promise made at grant and never slides; the ceiling is current policy.
 * So lowering `days` cuts every trust immediately with no row rewrite, and raising it extends
 * none beyond what was promised. */
export const effectiveExpiry = (
  row: Pick<TrustedDeviceRow, 'expiresAt' | 'createdAt'>,
  settings: Pick<TrustedDeviceSettings, 'days'>
): Date => {
  const stored = new Date(row.expiresAt).getTime();
  const ceiling = new Date(row.createdAt).getTime() + settings.days * DAY_MS;
  return new Date(Math.min(stored, ceiling));
};

export const isLive = (
  row: Pick<TrustedDeviceRow, 'expiresAt' | 'createdAt'>,
  settings: Pick<TrustedDeviceSettings, 'days'>,
  now: Date = new Date()
): boolean => now.getTime() < effectiveExpiry(row, settings).getTime();

export interface TrustedDeviceDeps {
  strapi: Core.Strapi;
  settings: () => Promise<TrustedDeviceSettings>;
  recordEvent: (
    userId: string,
    type: MfaEventType,
    metadata?: MfaEventMetadata
  ) => Promise<unknown>;
  /** Fire-and-forget, and never called inside a transaction: an email send must not sit on the
   * request's critical path. */
  notify: (
    userId: string,
    type: TrustedDeviceNotice,
    extra?: { byUserId?: string; count?: number }
  ) => void;
}

const toIso = (value: Date | string): string => new Date(value).toISOString();

/** Every function that decides anything keys on `userId`: the token's owner is never inferred
 * from the token alone. */
export const createTrustedDevices = ({
  strapi,
  settings,
  recordEvent,
  notify,
}: TrustedDeviceDeps) => {
  const query = () => createMfaQuery(strapi)(TRUSTED_DEVICE_UID);

  /** Null when there is nothing to bind to: no such user, or no `admin.auth.secret` (no admin can
   * sign in then anyway). A null binding grants no trust and honours none. */
  const currentBinding = async (userId: string): Promise<string | null> => {
    const secret = strapi.config.get<string | undefined>('admin.auth.secret');
    if (typeof secret !== 'string' || secret.length === 0) {
      return null;
    }
    const user = await strapi.db
      .query('admin::user')
      .findOne({ where: { id: userId }, select: ['id', 'password'] });
    return user ? passwordBindingOf(secret, user.password) : null;
  };

  const deleteRows = async (ids: Data.ID[]): Promise<void> => {
    if (ids.length === 0) {
      return;
    }
    await query().deleteMany({ where: { id: { $in: ids } } });
  };

  /** Returns the raw token exactly once, or null when the organisation does not offer trust (a
   * stale checkbox is not an error). It does not know which factor passed, which is what lets the
   * passkey login path reuse it unchanged. */
  const trustDevice = async (
    userId: string,
    context: { deviceId?: string; userAgent?: string | null }
  ): Promise<{ token: string; expiresAt: Date } | null> => {
    const current = await settings();
    if (!current.enabled) {
      return null;
    }

    const passwordBinding = await currentBinding(userId);
    if (passwordBinding === null) {
      return null;
    }

    const token = crypto.randomBytes(TRUST_TOKEN_BYTES).toString('hex');
    const expiresAt = new Date(Date.now() + current.days * DAY_MS);
    const deviceName = getDeviceName(context.userAgent) ?? null;

    await strapi.db.transaction(async () => {
      await query().create({
        data: {
          userId: Number(userId),
          tokenHash: hashTrustToken(token),
          deviceId: context.deviceId ?? null,
          deviceName,
          passwordBinding,
          expiresAt,
          lastUsedAt: null,
        },
      });

      const rows = (await query().findMany({
        where: { userId: Number(userId) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: ['id'],
      })) as Array<Pick<TrustedDeviceRow, 'id'>>;
      await deleteRows(rows.slice(MAX_TRUSTED_DEVICES_PER_USER).map((row) => row.id));

      // In the transaction with the row and the eviction: the grant and the audit trail that explains
      // it must land or fail together.
      await recordEvent(userId, 'device_trusted', {
        ...(deviceName ? { deviceName } : {}),
        days: current.days,
      });
    });

    notify(userId, 'device_trusted');

    return { token, expiresAt };
  };

  /** A dead row is deleted here, so a later raise of `days` cannot revive a trust an earlier cut
   * killed, and so is a row granted under another password: a password change revokes trust even
   * when it happened while nothing could revoke it (the future flag off, so no lifecycle ran). A
   * row owned by someone else is left alone and refused. */
  const consumeTrustedDevice = async (userId: string, token: string): Promise<boolean> => {
    const current = await settings();
    if (!current.enabled) {
      return false;
    }

    const row = (await query().findOne({
      where: { tokenHash: hashTrustToken(token) },
    })) as TrustedDeviceRow | null;
    if (!row || String(row.userId) !== String(userId)) {
      return false;
    }

    if (!isLive(row, current)) {
      await deleteRows([row.id]);
      return false;
    }

    const binding = await currentBinding(userId);
    if (binding === null || !bindingMatches(row.passwordBinding, binding)) {
      await deleteRows([row.id]);
      return false;
    }

    // The count comes from the UPDATE itself: a revoke landing after the read above leaves it at
    // zero, and a revoked trust must not be honoured.
    const { count } = await query().updateMany({
      where: { id: row.id },
      data: { lastUsedAt: new Date() },
    });
    if (count !== 1) {
      return false;
    }

    notify(userId, 'trusted_device_used');
    return true;
  };

  /** `current` is decided by hashing the presented cookie, never by `deviceId`, and the hash never
   * leaves this function. Dead rows met on the way are deleted. */
  const listTrustedDevices = async (
    userId: string,
    presentedToken?: string
  ): Promise<TrustedDevice[]> => {
    const current = await settings();
    const rows = (await query().findMany({
      where: { userId: Number(userId) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })) as TrustedDeviceRow[];

    const now = new Date();
    const live = rows.filter((row) => isLive(row, current, now));
    await deleteRows(rows.filter((row) => !isLive(row, current, now)).map((row) => row.id));

    const presentedHash = presentedToken ? hashTrustToken(presentedToken) : null;

    return (
      live
        .map((row) => ({
          id: String(row.id),
          deviceName: row.deviceName ?? null,
          createdAt: toIso(row.createdAt),
          expiresAt: effectiveExpiry(row, current).toISOString(),
          lastUsedAt: row.lastUsedAt ? toIso(row.lastUsedAt) : null,
          current: presentedHash !== null && row.tokenHash === presentedHash,
        }))
        // This orders only the "current first" half of the contract. The rest rests on `sort` being
        // stable and the `findMany` above being ordered: collapsing the two silently breaks it.
        .sort((a, b) => Number(b.current) - Number(a.current))
    );
  };

  /** Silent: the caller's own event covers it. Nothing to clear with the flag off, when the model
   * does not exist: the password binding refuses those trusts once it is back on. */
  const clearTrustedDevices = async (userId: string): Promise<number> => {
    if (!isMfaFlagOn(strapi)) {
      return 0;
    }
    const result = await query().deleteMany({ where: { userId: Number(userId) } });
    return result?.count ?? 0;
  };

  const clearAllTrustedDevices = async (): Promise<number> => {
    const result = await query().deleteMany({ where: {} });
    return result?.count ?? 0;
  };

  /** `current` tells the controller whether the deleted row is the one the presented cookie hashes
   * to, so it can clear that cookie. */
  const revokeTrustedDevice = async (
    userId: string,
    id: string,
    presentedToken?: string
  ): Promise<{ revoked: boolean; current: boolean }> => {
    const row = (await query().findOne({
      where: { id, userId: Number(userId) },
    })) as TrustedDeviceRow | null;
    if (!row) {
      return { revoked: false, current: false };
    }

    await deleteRows([row.id]);
    await recordEvent(userId, 'device_trust_revoked', {
      ...(row.deviceName ? { deviceName: row.deviceName } : {}),
      count: 1,
    });
    notify(userId, 'device_trust_revoked', { count: 1 });

    return {
      revoked: true,
      current: presentedToken !== undefined && row.tokenHash === hashTrustToken(presentedToken),
    };
  };

  /** Records and emits only when something was actually revoked, so an administrator acting on an
   * empty list leaves no notice behind. */
  const revokeAllTrustedDevices = async (
    userId: string,
    actor: { byUserId?: string } = {}
  ): Promise<number> => {
    const count = await clearTrustedDevices(userId);
    if (count > 0) {
      const extra = actor.byUserId ? { byUserId: actor.byUserId } : {};
      await recordEvent(userId, 'device_trust_revoked', { count, ...extra });
      notify(userId, 'device_trust_revoked', { count, ...extra });
    }
    return count;
  };

  /** Housekeeping: a dead row is already refused, and deleted, on read. Stored expiry only -- the
   * read-time ceiling needs no sweep. */
  const sweepExpiredTrustedDevices = async (): Promise<number> => {
    const result = await query().deleteMany({ where: { expiresAt: { $lt: new Date() } } });
    return result?.count ?? 0;
  };

  const trustedDeviceSettings = (): Promise<TrustedDeviceSettings> => settings();

  return {
    trustDevice,
    consumeTrustedDevice,
    listTrustedDevices,
    revokeTrustedDevice,
    revokeAllTrustedDevices,
    clearTrustedDevices,
    clearAllTrustedDevices,
    sweepExpiredTrustedDevices,
    trustedDeviceSettings,
  };
};
