import type { AdminUser } from '../../../shared/contracts/shared';
import emailChangedTemplate from '../config/email-templates/email-changed';

/**
 * Notices a request started and did not wait for. `settlePendingEmailChangedNotices`, called from
 * the admin destroy hook, waits for them so they do not outlive the container they log through.
 */
const pendingNotices = new Set<Promise<unknown>>();

const trackNotice = (promise: Promise<unknown>): void => {
  pendingNotices.add(promise);
  const forget = () => {
    pendingNotices.delete(promise);
  };
  promise.then(forget, forget);
};

/**
 * A notice can settle while Strapi is shutting down, when resolving the logger itself throws.
 * Logging a failed send must never turn into an unhandled rejection of its own.
 */
const logNoticeError = (error: unknown) => {
  try {
    strapi.log.error('Failed to send the email change notification', error);
  } catch {
    // The logger is gone; there is nowhere left to report this.
  }
};

/**
 * Tells the previous address that the account's email changed. Shared by `PUT /users/me` and
 * `PUT /users/:id`.
 *
 * Fire and forget, like the other account notices: many self-hosted instances configure no email
 * provider, so a failed send must not fail the update. The send never rejects.
 */
export const sendEmailChangedNotice = (
  user: Pick<AdminUser, 'email' | 'firstname'>,
  newEmail: string
): void => {
  if (!user.email) {
    return;
  }

  const previousEmail = user.email;

  trackNotice(
    Promise.resolve()
      .then(() =>
        strapi
          .plugin('email')
          .service('email')
          .sendTemplatedEmail(
            {
              to: previousEmail,
              from: strapi.config.get('admin.forgotPassword.from'),
              replyTo: strapi.config.get('admin.forgotPassword.replyTo'),
            },
            emailChangedTemplate,
            {
              user: { email: previousEmail, firstname: user.firstname },
              newEmail,
              changedAt: new Date().toISOString(),
            }
          )
      )
      .catch(logNoticeError)
  );
};

/**
 * Waits for every email change notice still in flight, for the admin destroy hook. Bounded, so a
 * provider that never answers cannot hold shutdown open.
 */
export const settlePendingEmailChangedNotices = async ({
  timeoutMs = 5000,
}: { timeoutMs?: number } = {}): Promise<void> => {
  if (pendingNotices.size === 0) {
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
  });

  try {
    await Promise.race([Promise.allSettled(Array.from(pendingNotices)), timedOut]);
  } finally {
    clearTimeout(timer);
  }
};
