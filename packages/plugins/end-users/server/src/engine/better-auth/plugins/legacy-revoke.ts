/**
 * `legacy-revoke`: a password change, or a revoke of the other sessions or of all of them, signs the
 * user out of the old Users & Permissions tokens too, which Better Auth's own revoke does not reach.
 *
 * It is installed whether or not the compatibility mode is on. The moment of the revoke is written
 * on the user (`legacyTokensRevokedAt`) either way, so a user who signed out everywhere before the
 * mode was on does not get their old tokens back when it is turned on later, while
 * `legacyJwt.until` is still in the future. The part that ends the old sessions held by core's
 * session manager does nothing without the old origin.
 *
 * The compat shape of a password change runs the native route through the engine, so it passes
 * through this hook as well.
 *
 * A change of email address ends every other session of the user as well, native and old alike:
 * the address is what a password reset is sent to, so a session that was open before it moved
 * cannot be trusted after. The link makes no session of its own; when it is opened from a session
 * of the same user, that one is kept (Better Auth re-sets it with the new address).
 */
import { APIError, createAuthMiddleware } from 'better-auth/api';
import type { BetterAuthPlugin } from 'better-auth';
import type { Core } from '@strapi/types';

import { revokeLegacySessions } from '../../../compat/legacy-sessions';
import { isLiveToken } from './single-use-verification';
import { tokenPayload } from './strapi-email';

/** The native routes that end sessions of the caller's user other than, or including, the one in use */
export const SESSION_REVOKING_PATHS = new Set<string>([
  '/change-password',
  '/revoke-sessions',
  '/revoke-other-sessions',
]);

const VERIFY_EMAIL_PATH = '/verify-email';

/** The first step of a change of address, which only sends the mail to the new one */
const CHANGE_CONFIRMATION = 'change-email-confirmation';

/**
 * Whether Better Auth answered with an error: an error of its own, or a redirect with `error` in its
 * query. A `callbackURL` that carried an `error` of its own counts as a failure too, so that nothing
 * is ended on an answer that cannot be told apart from one.
 */
const answeredWithError = (returned: unknown): boolean => {
  if (!(returned instanceof APIError)) {
    return false;
  }

  if (returned.status !== 'FOUND') {
    return true;
  }

  const location = returned.headers instanceof Headers ? returned.headers.get('location') : null;

  return !location || new URL(location, 'http://localhost').searchParams.has('error');
};

export const legacyRevoke = (strapi: Core.Strapi): BetterAuthPlugin => ({
  id: 'legacy-revoke',
  hooks: {
    after: [
      {
        matcher: (context) => SESSION_REVOKING_PATHS.has(context.path as string),
        handler: createAuthMiddleware(async (ctx) => {
          const userId = ctx.context.session?.user.id;

          if (userId && !(ctx.context.returned instanceof APIError)) {
            await revokeLegacySessions(strapi, userId);
          }
        }),
      },
      {
        matcher: (context) => context.path === VERIFY_EMAIL_PATH,
        handler: createAuthMiddleware(async (ctx) => {
          // Only the last step of a change of address puts the new one in place: the first step only
          // sends the mail to the new address, and a plain verification names no `updateTo`
          const token = ctx.query?.token;

          // The payload is trusted only from a link this server signed, that is still live, and
          // that Better Auth took
          if (typeof token !== 'string' || !isLiveToken(token, ctx.context.secret)) {
            return;
          }

          const { updateTo, requestType, userId } = tokenPayload(token);

          if (!updateTo || !userId || requestType === CHANGE_CONFIRMATION) {
            return;
          }

          if (answeredWithError(ctx.context.returned)) {
            return;
          }

          const user = await ctx.context.internalAdapter.findUserById(userId);

          if (!user || user.email.toLowerCase() !== updateTo.toLowerCase()) {
            return;
          }

          // The caller's own session, when it is the same user's, is the one that sees the new address
          // (Better Auth re-sets it, which shows as the new session too)
          const caller = (ctx.context.newSession ?? ctx.context.session) as
            { session: { token: string }; user: { id: string } } | null | undefined;
          const kept = caller?.user.id === user.id ? caller.session.token : undefined;

          const others = (await ctx.context.internalAdapter.listSessions(user.id))
            .map((session) => session.token)
            .filter((token) => token !== kept);

          if (others.length > 0) {
            await ctx.context.internalAdapter.deleteSessions(others);
          }

          await revokeLegacySessions(strapi, user.id);
        }),
      },
    ],
  },
});
