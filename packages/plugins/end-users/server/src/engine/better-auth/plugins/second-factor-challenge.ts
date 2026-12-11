/**
 * `second-factor-challenge`: a user who turned two-factor on is asked for it at every sign-in that
 * has no second factor of its own, not only at the password one.
 *
 * Better Auth's `twoFactor` plugin puts the challenge behind `/sign-in/email`, `/sign-in/username`
 * and `/sign-in/phone-number`, and nowhere else. A magic link, an emailed code or a texted code
 * signs in on its own endpoint, so a user who enrolled an authenticator got a full session from the
 * mailbox or the phone alone. This plugin gives those endpoints the same answer: the session the
 * sign-in just made is removed, and the response is `{ twoFactorRedirect: true }` with the same
 * `two_factor` cookie, so the client finishes with the same `/two-factor/verify-*` calls and the
 * session that makes is marked by `second-factor`.
 *
 * The link that confirms a change of address is one of them: when the request has no session of its
 * own, Better Auth signs whoever opens the link in, and the mailbox of the new address must not
 * stand in for the second factor either. When the request does carry a session, Better Auth only
 * re-sets that session, and it is left alone.
 *
 * Two sign-ins are left out on purpose. A provider (social or OpenID Connect) sign-in is the identity
 * provider's to secure, as an SSO sign-in is in the admin panel. A passkey is two factors in one
 * (the device and the user's check on it), but only when the authenticator really checked the user:
 * a passkey that only proved possession of the device is challenged like a link.
 *
 * When the answer is a redirect (a magic link followed from an email, with a `callbackURL`), the
 * browser would follow it and drop the body, leaving the user signed out with no way to know why. So
 * the redirect goes on to the same address, with `twoFactorRedirect=true` added to its query. That is
 * the flag Better Auth's own client reads in the JSON answer, and the front end that gets it asks
 * for the code with the `two_factor` cookie it was just given.
 *
 * No trusted device skips this: the trusted-device cookie is a feature of the password sign-in, and
 * a link or a code is asked for the second factor every time.
 *
 * It is installed between `twoFactor` and `bearer`, so the bearer plugin's after-hook runs after
 * this one and never hands out a token for a session that no longer exists.
 */
import { createAuthMiddleware } from 'better-auth/api';
import { generateRandomString } from 'better-auth/crypto';
import { deleteSessionCookie } from 'better-auth/cookies';
import type { BetterAuthPlugin } from 'better-auth';

import { userVerified } from './second-factor';

/** The `two_factor` cookie's name, as the `twoFactor` plugin sets it. */
const TWO_FACTOR_COOKIE = 'two_factor';

/** The lifetime of the challenge when `twoFactor` is not given one of its own (its own default). */
const DEFAULT_CHALLENGE_SECONDS = 600;

const VERIFY_EMAIL_PATH = '/verify-email';
const PASSKEY_SIGN_IN_PATH = '/passkey/verify-authentication';

/** The settings of the `twoFactor` plugin this one answers for. */
interface TwoFactorSettings {
  twoFactorCookieMaxAge?: number;
  totpOptions?: { disable?: boolean };
  otpOptions?: { sendOTP?: unknown };
}

/**
 * The sign-ins that make a session without a second factor, which this plugin challenges:
 * the magic link, the emailed sign-in code (and the code that verifies an address, which signs in
 * too), the texted code and the link that confirms a change of address. The passkey sign-in is
 * challenged only when it did not verify the user, so it is not in this list.
 */
export const UNCHALLENGED_SIGN_IN_PATHS: ReadonlySet<string> = new Set([
  '/magic-link/verify',
  '/sign-in/email-otp',
  '/email-otp/verify-email',
  '/phone-number/verify',
  VERIFY_EMAIL_PATH,
]);

const redirectLocation = (returned: unknown): string | null => {
  const { status, headers } = (returned ?? {}) as { status?: unknown; headers?: unknown };

  // A redirect is the error that `ctx.redirect` throws, a 302 with the address in `location`
  if (status !== 'FOUND' || !(headers instanceof Headers)) {
    return null;
  }

  return headers.get('location');
};

export const secondFactorChallenge = (): BetterAuthPlugin => ({
  id: 'second-factor-challenge',

  hooks: {
    after: [
      {
        matcher: (context) =>
          UNCHALLENGED_SIGN_IN_PATHS.has(context.path as string) ||
          context.path === PASSKEY_SIGN_IN_PATH,
        handler: createAuthMiddleware(async (ctx) => {
          const data = ctx.context.newSession;

          // No session was made (the sign-in failed, or it only verified an address), or the user
          // has nothing to ask for
          if (!data || data.user.twoFactorEnabled !== true) {
            return;
          }

          // A passkey that checked the user is two factors in one
          if (ctx.path === PASSKEY_SIGN_IN_PATH && userVerified(ctx)) {
            return;
          }

          // A change of address confirmed by a request that already has a session: Better Auth set
          // that very session again, and it was not made by this link
          if (
            ctx.path === VERIFY_EMAIL_PATH &&
            data.session.token === ctx.context.session?.session.token
          ) {
            return;
          }

          // The session the sign-in made is not one yet: it is removed, with its cookie, and the
          // two-factor challenge takes its place
          deleteSessionCookie(ctx, true);
          await ctx.context.internalAdapter.deleteSession(data.session.token);
          ctx.context.setNewSession(null);

          // The lifetime and the methods are the `twoFactor` plugin's own settings, so the
          // challenge is the one that plugin would have made
          const settings = (
            ctx.context.getPlugin('two-factor') as { options?: TwoFactorSettings } | null
          )?.options;
          const maxAge = settings?.twoFactorCookieMaxAge ?? DEFAULT_CHALLENGE_SECONDS;
          const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE, { maxAge });
          const identifier = `2fa-${generateRandomString(20)}`;
          const expiresAt = new Date(Date.now() + maxAge * 1000);

          await ctx.context.internalAdapter.createVerificationValue({
            value: data.user.id,
            identifier,
            expiresAt,
          });
          await ctx.context.internalAdapter.createVerificationValue({
            value: '0',
            identifier: `2fa-attempts-${identifier}`,
            expiresAt,
          });
          await ctx.setSignedCookie(cookie.name, identifier, ctx.context.secret, cookie.attributes);

          // An authenticator is offered when the user finished setting one up and the project has
          // not turned it off; the emailed code when the project gave `twoFactor` a sender
          const twoFactorMethods: string[] = [];

          if (!settings?.totpOptions?.disable) {
            const row = (await ctx.context.adapter.findOne({
              model: 'twoFactor',
              where: [{ field: 'userId', value: data.user.id }],
            })) as { verified?: boolean | null } | null;

            if (row && row.verified !== false) {
              twoFactorMethods.push('totp');
            }
          }

          if (settings?.otpOptions?.sendOTP) {
            twoFactorMethods.push('otp');
          }

          // A browser that followed a link is sent on to where it was going, with the flag a front
          // end can act on. The `two_factor` cookie travels with the redirect.
          const location = redirectLocation(ctx.context.returned);

          if (location) {
            const target = new URL(location, ctx.context.baseURL);

            target.searchParams.set('twoFactorRedirect', 'true');

            throw ctx.redirect(target.toString());
          }

          return ctx.json({ twoFactorRedirect: true, twoFactorMethods });
        }),
      },
    ],
  },
});
