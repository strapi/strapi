import type { Data } from '@strapi/types';
import type { MfaEventNotice, MfaRecentEvent } from '../../../shared/contracts/mfa';
import { isMfaFlagOn } from '../mfa/flag';
import type { AdminSessionFamily } from '../../../shared/utils/session-auth';
import type { MfaContext } from './mfa-context';
import type { MfaSessions } from './mfa-sessions';
import {
  MAX_EVENTS_PER_USER,
  RECENT_EVENTS_LIMIT,
  userIdOf,
  type MfaEventMetadata,
  type MfaEventType,
} from './mfa-types';

/**
 * The `admin::mfa-event` rows: what each account's security notices, its recent-events history
 * and the recovery-code acknowledgement read. Every row records the login family whose request
 * caused it, so that login is not told about its own actions.
 */
export const createMfaEvents = (
  { strapi, eventQuery }: Pick<MfaContext, 'strapi' | 'eventQuery'>,
  { sessionFamily, hasOlderLiveFamily }: Pick<MfaSessions, 'sessionFamily' | 'hasOlderLiveFamily'>
) => {
  /** Events a request recorded before it had a session, keyed by that request: a login writes them,
   * then `claimRequestEvents` hands them to the login family the login issues. */
  const pendingRequestEvents = new WeakMap<object, Data.ID[]>();

  const currentRequest = () =>
    strapi.requestContext?.get?.() as { state?: { session?: { id?: string } } } | undefined;

  /** Read once per request: `recordEvent` can run several times in one. */
  const requestFamilies = new WeakMap<
    object,
    { sessionId: string; family: Promise<AdminSessionFamily | null> }
  >();

  const currentFamilyId = async (): Promise<string | null> => {
    const request = currentRequest();
    const sessionId = request?.state?.session?.id;
    if (!request || !sessionId) {
      return null;
    }
    let cached = requestFamilies.get(request);
    if (cached?.sessionId !== sessionId) {
      cached = { sessionId, family: sessionFamily(sessionId) };
      requestFamilies.set(request, cached);
    }
    const { family } = cached;
    // A session row gone mid-request still names *a* session: keep it rather than drop ownership.
    return (await family)?.familyId ?? sessionId;
  };

  /** Metadata is neutral context only: these rows are readable wherever admin data is. The
   * `familyId` column holds the login family whose request caused the event, so that family is
   * not notified of its own actions. */
  const recordEvent = async (
    userId: string,
    type: MfaEventType,
    metadata: MfaEventMetadata = {},
    { seen = false }: { seen?: boolean } = {}
  ): Promise<Data.ID | undefined> => {
    const request = currentRequest();
    const familyId = await currentFamilyId();
    const row = await eventQuery().create({
      data: {
        userId: userIdOf(userId),
        type,
        metadata,
        seenAt: seen ? new Date() : null,
        familyId,
      },
    });
    if (request && !familyId && row?.id !== undefined) {
      pendingRequestEvents.set(request, [...(pendingRequestEvents.get(request) ?? []), row.id]);
    }

    // The prune is housekeeping against a soft cap, and it must never cost the caller its write.
    // Inside an ambient transaction it cannot be made safe by catching: on Postgres and MySQL a
    // failed statement aborts the whole transaction, so the catch below would return normally
    // while every later statement -- and the commit -- fails. `recordEvent` runs inside three
    // transactions (`issueRecoveryCodes`, `trustDevice`, `registerPasskey`), and the first is
    // itself nested in `completeEnrolment`'s, so the blast radius is an entire enrolment.
    //
    // So: skip it there and let the next untransacted event for this user do it. Rows past the cap
    // live a little longer; nothing reads them by position. SQLite would survive the catch, but
    // one behaviour on every dialect is worth more than pruning a few events sooner on one.
    if (strapi.db.inTransaction()) {
      return row?.id;
    }

    try {
      await pruneEvents(userId);
    } catch (error) {
      strapi.log.error('Failed to prune admin::mfa-event rows', error);
    }
    return row?.id;
  };

  /**
   * Caps the `admin::mfa-event` rows one account can accumulate. Two exemptions, at any age:
   *  - the *newest* `recovery_codes_issued` row, the only marker `areCodesAcknowledged` reads.
   *    Exempting every marker instead would let a repeatedly regenerating account grow forever.
   * The attempt counter is a column on the state row, not these rows, so pruning a
   * `challenge_failed` notice never lets an attacker outlast the throttle.
   */
  const pruneEvents = async (userId: string): Promise<void> => {
    const total = await eventQuery().count({ where: { userId: userIdOf(userId) } });
    if (total <= MAX_EVENTS_PER_USER) {
      return;
    }

    const [cutoff] = await eventQuery().findMany({
      where: { userId: userIdOf(userId) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      offset: MAX_EVENTS_PER_USER - 1,
      limit: 1,
    });

    if (!cutoff) {
      return;
    }

    // The newest marker is the only one `areCodesAcknowledged` reads, so the only one worth keeping.
    const newestMarker = await eventQuery().findOne({
      where: { userId: userIdOf(userId), type: 'recovery_codes_issued' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    await eventQuery().deleteMany({
      where: {
        userId: userIdOf(userId),
        createdAt: { $lt: new Date(cutoff.createdAt) },
        ...(newestMarker
          ? {
              $or: [{ type: { $ne: 'recovery_codes_issued' } }, { id: { $ne: newestMarker.id } }],
            }
          : { type: { $ne: 'recovery_codes_issued' } }),
      },
    });
  };

  /** Only `acknowledgeCodes` may ever clear the marker, even if a caller passes its id in `ids`. */
  const NOT_ACKNOWLEDGEMENT_MARKER = {
    $notIn: ['recovery_codes_issued'] as const,
  };

  /** Matches every event except the ones login family `familyId` caused. Spelled with the null
   * branch because SQL's `<>` never matches a NULL column. */
  const notFromFamily = (familyId?: string) =>
    familyId ? { $or: [{ familyId: null }, { familyId: { $ne: familyId } }] } : {};

  /** Called once a login has issued its session: the events it recorded on the way (a recovery
   * code, a device trusted) were caused by that login's family. */
  const claimRequestEvents = async (familyId: string): Promise<void> => {
    // Reached on every admin login: with the flag off, nothing may touch a two-factor model
    if (!isMfaFlagOn(strapi)) {
      return;
    }
    const request = currentRequest();
    const ids = request ? pendingRequestEvents.get(request) : undefined;
    if (!request || !ids?.length) {
      return;
    }
    pendingRequestEvents.delete(request);
    await eventQuery().updateMany({
      where: { id: { $in: ids }, familyId: null },
      data: { familyId },
    });
  };

  /** `currentSessionId` leaves out what the caller's own login did: it already knows. */
  const unseenEvents = async (
    userId: string,
    currentSessionId?: string
  ): Promise<MfaEventNotice[]> => {
    const family = await sessionFamily(currentSessionId);
    const rows = await eventQuery().findMany({
      where: {
        userId: userIdOf(userId),
        seenAt: null,
        type: NOT_ACKNOWLEDGEMENT_MARKER,
        ...notFromFamily(family?.familyId ?? currentSessionId),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    return rows.map((row) => ({
      id: row.id,
      type: row.type,
      metadata: row.metadata ?? {},
      createdAt: new Date(row.createdAt).toISOString(),
      seenAt: row.seenAt ? new Date(row.seenAt).toISOString() : null,
    }));
  };

  /**
   * The newest events on the account for the profile's "Recent security events", seen or not, and
   * *including* the caller's own login's: the profile is the account's history, so a recovery-code
   * login or a passkey added from this very session belongs there even though the notices feed
   * (`unseenEvents`) rightly leaves them out.
   *
   * `isNew` is `unseenEvents`' own rule (unseen, and not caused by this login), so the "New" badge
   * matches the security notice. `canMarkSeen` is `markEventsSeen`'s rule: it is also false for
   * events from before this login began while an older login is live, which this login may not
   * clear. The profile offers "Mark all as seen" only while some row can actually be cleared.
   */
  const recentEvents = async (
    userId: string,
    currentSessionId?: string
  ): Promise<MfaRecentEvent[]> => {
    const family = await sessionFamily(currentSessionId);
    const ownFamily = family?.familyId ?? currentSessionId;
    const rows = await eventQuery().findMany({
      where: { userId: userIdOf(userId), type: NOT_ACKNOWLEDGEMENT_MARKER },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      limit: RECENT_EVENTS_LIMIT,
    });

    const isNewRow = (row: (typeof rows)[number]) =>
      !row.seenAt && !(ownFamily && row.familyId === ownFamily);
    // Read once, and only when it can matter: the session list is not free.
    const olderLive =
      family && rows.some(isNewRow) ? await hasOlderLiveFamily(userId, family) : false;

    return rows.map((row) => {
      const isNew = isNewRow(row);
      const createdAt = new Date(row.createdAt);
      return {
        id: row.id,
        type: row.type,
        metadata: row.metadata ?? {},
        createdAt: createdAt.toISOString(),
        seenAt: row.seenAt ? new Date(row.seenAt).toISOString() : null,
        isNew,
        canMarkSeen: isNew && (!olderLive || !family || createdAt >= new Date(family.startedAt)),
      };
    });
  };

  /**
   * `userId` is always in the `where` and `ids` only narrows further, so a foreign id can never
   * reach another user's row. An *absent* `ids` marks everything; an *empty* array marks nothing.
   *
   * A login never clears its own family's events (the other logins still need them) and, while an
   * older login is live, never clears events from before it began (see `hasOlderLiveFamily`).
   */
  const markEventsSeen = async (
    userId: string,
    ids?: Data.ID[],
    currentSessionId?: string
  ): Promise<void> => {
    const family = await sessionFamily(currentSessionId);
    const where: Record<string, unknown> = {
      userId: userIdOf(userId),
      type: NOT_ACKNOWLEDGEMENT_MARKER,
      ...notFromFamily(family?.familyId ?? currentSessionId),
    };
    if (ids) {
      where.id = { $in: ids };
    }
    if (family && (await hasOlderLiveFamily(userId, family))) {
      where.createdAt = { $gte: family.startedAt };
    }

    await eventQuery().updateMany({ where, data: { seenAt: new Date() } });
  };

  /**
   * Reads only the newest marker, or an already-acknowledged older one makes a just-regenerated set
   * read as acknowledged. Ordered by `createdAt` *and* `id`, because two can share a millisecond.
   */
  const areCodesAcknowledged = async (userId: string): Promise<boolean> => {
    const latest = await eventQuery().findOne({
      where: { userId: userIdOf(userId), type: 'recovery_codes_issued' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    return Boolean(latest?.seenAt);
  };

  const acknowledgeCodes = async (userId: string): Promise<void> => {
    await eventQuery().updateMany({
      where: { userId: userIdOf(userId), type: 'recovery_codes_issued', seenAt: null },
      data: { seenAt: new Date() },
    });
  };

  return {
    recordEvent,
    pruneEvents,
    claimRequestEvents,
    unseenEvents,
    recentEvents,
    markEventsSeen,
    areCodesAcknowledged,
    acknowledgeCodes,
  };
};

export type MfaEvents = ReturnType<typeof createMfaEvents>;
