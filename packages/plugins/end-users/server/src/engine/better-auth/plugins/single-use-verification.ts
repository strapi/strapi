/**
 * `single-use-verification`: a link that confirms an address works once, for 24 hours.
 *
 * Better Auth's verification token is a signed value that holds its own expiry (`expiresIn`) and
 * nothing is stored for it, so the same link confirms again for as long as it lives. That is
 * harmless for a plain confirmation (the address is confirmed already) but not for the link that
 * moves an account to a new address, and not for what answers a confirmation with a session. So the
 * first successful use of a token leaves a mark behind, and a token that has one is refused as
 * invalid, as a token that has expired is.
 *
 * One use is let through: a plain confirmation of an address that is confirmed already. It changes
 * nothing, and a mail scanner that opens a link before the person does would otherwise leave them
 * with an error page over an address that is in fact confirmed.
 *
 * The mark is the SHA-256 of the token, never the token: it is stored in the verification table as
 * `email-verification-used:<hash>`, so a copy of the table holds nothing that can be followed. It
 * lasts as long as a token can, so the table does not keep it longer than it is useful.
 *
 * The mark is written when the use has succeeded, which leaves a gap: two requests that arrive
 * together both find no mark. So the first use is claimed before it runs, with a count the database
 * applies (`linkClaimKey`, in the table behind the sign-in lockout): one of two parallel requests
 * gets the claim and the other is refused as a used link. A use that fails gives the claim back, so
 * a link that did not work is still good. Only a token Better Auth would accept is claimed (signed
 * with the server's secret and not expired), so a request with a made-up token writes nothing.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import type { BetterAuthPlugin } from 'better-auth';
import type { Core } from '@strapi/types';

import { linkClaimKey, releaseAttempt, reserveAttempt } from '../lockout-counter';
import { tokenPayload } from './strapi-email';

/** How long a verification link is good for: Better Auth's `emailVerification.expiresIn`, in seconds. */
export const EMAIL_VERIFICATION_LIFETIME = 24 * 60 * 60;

/**
 * How long a claim lasts if nothing gives it back or replaces it. The mark takes over as soon as the
 * use succeeds, so this only has to outlast a request.
 */
const CLAIM_WINDOW = { maxAttempts: 1, durationMinutes: 5 };

const VERIFY_PATH = '/verify-email';
const USED_PREFIX = 'email-verification-used:';

const markOf = (token: unknown): string | null =>
  typeof token === 'string' && token !== ''
    ? `${USED_PREFIX}${createHash('sha256').update(token).digest('hex')}`
    : null;

/** Whether the token is one this server signed (HS256 with its secret) and has not expired. */
export const isLiveToken = (token: string, secret: string): boolean => {
  const [header, payload, signature, ...rest] = token.split('.');

  if (!header || !payload || !signature || rest.length > 0) {
    return false;
  }

  const expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest();
  const given = Buffer.from(signature, 'base64url');

  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return false;
  }

  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      exp?: unknown;
    };

    return typeof exp === 'number' && exp * 1000 > Date.now();
  } catch {
    return false;
  }
};

/**
 * Whether the answer of `/verify-email` is a failure. Better Auth answers a failed link either with
 * an error, or, when the link carries a `callbackURL`, with a redirect to it that has `error=<code>`
 * added. A redirect that has no such parameter is a success. A `callbackURL` that already carried an
 * `error` of its own cannot be told apart from a failure, and is counted as one that did not happen:
 * the claim is kept, which can only make a link that was used once refuse a second try.
 */
const verificationFailed = (returned: unknown, callbackURL: unknown): boolean => {
  if (!isAPIError(returned)) {
    return false;
  }

  if (returned.status !== 'FOUND') {
    return true;
  }

  const location = returned.headers instanceof Headers ? returned.headers.get('location') : null;

  if (!location) {
    return false;
  }

  const has = (address: string) => new URL(address, 'http://localhost').searchParams.has('error');

  return has(location) && !(typeof callbackURL === 'string' && has(callbackURL));
};

export const singleUseVerification = (strapi: Core.Strapi): BetterAuthPlugin => {
  /**
   * The requests that are the first use of their link, by the request's own context, with the key
   * of the claim they hold (`null` when the caller serializes its calls itself)
   */
  const claims = new WeakMap<object, string | null>();

  return {
    id: 'single-use-verification',

    hooks: {
      before: [
        {
          matcher: (context) => context.path === VERIFY_PATH,
          handler: createAuthMiddleware(async (ctx) => {
            const token = (ctx.query as { token?: unknown } | undefined)?.token;
            const mark = markOf(token);

            // Better Auth refuses a token it did not sign or that has expired, and nothing here
            // is worth a row for it
            if (!mark || !isLiveToken(token as string, ctx.context.secret)) {
              return;
            }

            const used = await ctx.context.internalAdapter.findVerificationValue(mark);

            if (used && used.expiresAt > new Date()) {
              // A confirmation that changes nothing (not a change of address, the address already
              // confirmed) is not a second use of anything
              const { email, updateTo } = tokenPayload(token);
              const found =
                email && !updateTo
                  ? await ctx.context.internalAdapter.findUserByEmail(email)
                  : null;

              if (found?.user.emailVerified === true) {
                return;
              }

              throw new APIError('UNAUTHORIZED', {
                code: 'INVALID_TOKEN',
                message: 'Invalid token',
              });
            }

            // A caller that holds a transaction of its own (the confirmation of the compatibility
            // routes) runs its calls one after the other with a row lock, and a claim made on
            // another connection would wait for that transaction while it waits for the claim
            if (strapi.db.inTransaction()) {
              claims.set(ctx.context, null);

              return;
            }

            // The first use: one request gets the claim, a parallel one is told the link is used
            const key = linkClaimKey(token as string);

            if ((await reserveAttempt(strapi, key, CLAIM_WINDOW)) > 1) {
              throw new APIError('UNAUTHORIZED', {
                code: 'INVALID_TOKEN',
                message: 'Invalid token',
              });
            }

            claims.set(ctx.context, key);
          }),
        },
      ],
      after: [
        {
          matcher: (context) => context.path === VERIFY_PATH,
          handler: createAuthMiddleware(async (ctx) => {
            // Not the first use of this link: it is marked already, or there is nothing to mark
            if (!claims.has(ctx.context)) {
              return;
            }

            const key = claims.get(ctx.context);

            claims.delete(ctx.context);

            const query = ctx.query as { token?: unknown; callbackURL?: unknown } | undefined;

            // A link that did not work is still good: the claim goes back
            if (verificationFailed(ctx.context.returned, query?.callbackURL)) {
              if (key) {
                await releaseAttempt(strapi, key);
              }

              return;
            }

            const mark = markOf(query?.token);

            if (!mark || (await ctx.context.internalAdapter.findVerificationValue(mark))) {
              return;
            }

            await ctx.context.internalAdapter.createVerificationValue({
              identifier: mark,
              value: '1',
              expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_LIFETIME * 1000),
            });
          }),
        },
      ],
    },
  };
};
