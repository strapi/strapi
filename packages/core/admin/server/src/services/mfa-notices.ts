import type { MfaAuditOnlyNotice, MfaEventType } from '../../../shared/contracts/mfa';
import mfaChangedTemplate from '../config/email-templates/mfa-changed';
import type { MfaContext } from './mfa-context';

/**
 * Derived so it cannot drift from the row types. The exclusions are rows `recordEvent` alone
 * serves: emailing every recovery-code use would tell an attacker who has already stolen one that
 * the account holder is about to find out. `recovery_codes_regenerated` is a notice, so it is
 * announced on the hub (and audited) but, like a passkey being added, not emailed.
 */
export type MfaChangeNotice =
  | Exclude<MfaEventType, 'recovery_code_used' | 'recovery_codes_issued' | 'grace_started'>
  | MfaAuditOnlyNotice;

/** Written out rather than derived, so a new hub-only notice cannot start demanding an email
 * phrase. */
type EmailedNotice =
  'enabled' | 'disabled' | 'reset' | 'authenticator_replaced' | 'authenticator_removed';

/**
 * The announcements of two-factor changes: the hub event every notice fires (what the EE audit
 * log records) and, for `EmailedNotice`, the email to the account holder. Nothing here is on a
 * request's critical path, and nothing outlives shutdown: `settlePendingNotices` waits for them.
 */
export const createMfaNotices = ({
  strapi,
  userQuery,
}: Pick<MfaContext, 'strapi' | 'userQuery'>) => {
  const EMAILED_NOTICES: ReadonlySet<MfaChangeNotice> = new Set<EmailedNotice>([
    'enabled',
    'disabled',
    'reset',
    'authenticator_replaced',
    'authenticator_removed',
  ]);

  const isEmailedNotice = (type: MfaChangeNotice): type is EmailedNotice =>
    EMAILED_NOTICES.has(type);

  /** Keyed on `EmailedNotice`, so the typecheck holds it exhaustive. */
  const CHANGE_NOTICE_TEXT: Record<EmailedNotice, string> = {
    enabled: 'enabled',
    disabled: 'disabled',
    reset: 'reset',
    authenticator_replaced: 'moved to a new authenticator app',
    authenticator_removed: 'changed to passkeys only',
  };

  /**
   * Notices a request path started and did not wait for. `settlePendingNotices`, called from the
   * admin destroy hook, waits for them so they do not outlive the container they log through.
   */
  const pendingNotices = new Set<Promise<unknown>>();

  const trackNotice = <T>(promise: Promise<T>): Promise<T> => {
    pendingNotices.add(promise);
    const forget = () => {
      pendingNotices.delete(promise);
    };
    promise.then(forget, forget);
    return promise;
  };

  /**
   * A notice can settle while Strapi is shutting down, when resolving the logger itself throws.
   * Logging a notice failure must never turn into an unhandled rejection of its own.
   */
  const logNoticeError = (message: string, meta: unknown) => {
    try {
      strapi.log.error(message, meta);
    } catch {
      // The logger is gone; there is nowhere left to report this.
    }
  };

  /**
   * Fire and forget, as `forgotPassword` is: many self-hosted instances configure no provider, so
   * email cannot be a hard dependency of a security control.
   *
   * The hub event fires for every notice type and is how EE audit logging observes them. Email goes
   * only to `EmailedNotice` -- mailing every wrong code would let anyone who knows the password
   * flood the account holder's inbox.
   *
   * The returned promise never rejects. The hub emit
   * is detached rather than part of it: `eventHub.emit` awaits every subscriber, and with EE audit
   * logging on that means a `findOne` and an insert, either of which can throw. Its failures are
   * logged, not propagated. Request paths use `notify` instead, which does not return the promise.
   * Both halves are tracked in `pendingNotices` so shutdown can wait for them.
   */
  const sendNotice = (
    userId: string,
    type: MfaChangeNotice,
    extra: { byUserId?: string; count?: number } = {}
  ): Promise<void> => {
    const event = `admin.mfa.${type.replaceAll('_', '.')}`;
    trackNotice(
      strapi.eventHub.emit(event, { userId, ...extra }).catch((error) => {
        logNoticeError(`An event listener failed while handling ${event}`, { error });
      })
    );

    if (!isEmailedNotice(type)) {
      return Promise.resolve();
    }

    const change = CHANGE_NOTICE_TEXT[type];

    return trackNotice(
      (async () => {
        try {
          const user = await userQuery().findOne({
            where: { id: userId },
            select: ['email', 'firstname'],
          });
          if (!user?.email) return;

          await strapi
            .plugin('email')
            .service('email')
            .sendTemplatedEmail(
              {
                to: user.email,
                from: strapi.config.get('admin.forgotPassword.from'),
                replyTo: strapi.config.get('admin.forgotPassword.replyTo'),
              },
              strapi.config.get('admin.auth.mfa.emailTemplate', mfaChangedTemplate),
              {
                user: { email: user.email, firstname: user.firstname },
                change,
                changedAt: new Date().toISOString(),
              }
            );
        } catch (error) {
          logNoticeError('Failed to send the two-factor change notification', error);
        }
      })()
    );
  };

  /**
   * `sendNotice` for request paths: an email send must not sit on the request's critical path, so
   * nothing here is awaited. `sendNotice` already never rejects; the `.catch` keeps it that way
   * should that ever change, rather than turning into an unhandled rejection.
   */
  const notify = (
    userId: string,
    type: MfaChangeNotice,
    extra: { byUserId?: string; count?: number } = {}
  ): void => {
    sendNotice(userId, type, extra).catch((error) => {
      logNoticeError('Failed to send the two-factor change notification', error);
    });
  };

  /**
   * Waits for every notice still in flight, for the admin destroy hook. Bounded, so a provider that
   * never answers cannot hold shutdown open. Loops because a settling notice can start another.
   */
  const settlePendingNotices = async ({ timeoutMs = 5000 }: { timeoutMs?: number } = {}) => {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref?.();
    });

    try {
      while (pendingNotices.size > 0) {
        const outcome = await Promise.race([
          Promise.allSettled(Array.from(pendingNotices)),
          timedOut,
        ]);
        if (outcome === 'timeout') return;
      }
    } finally {
      clearTimeout(timer);
    }
  };

  /** A detached hub emit with no email, tracked for shutdown like the notices. */
  const announce = (event: string, payload: Record<string, unknown>): void => {
    trackNotice(
      strapi.eventHub.emit(event, payload).catch((error) => {
        logNoticeError(`An event listener failed while handling ${event}`, { error });
      })
    );
  };

  return { sendNotice, notify, announce, settlePendingNotices };
};

export type MfaNotices = ReturnType<typeof createMfaNotices>;
