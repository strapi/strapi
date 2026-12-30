/**
 * `session-lifetime`: a session has an absolute lifetime that nothing resets.
 *
 * Better Auth renews a session's `expiresAt` each time it is used after `session.updateAge`, so a
 * client that keeps using one is never signed out. That is the idle timeout (`session.expiresIn`).
 * `session.maxSessionLifespan` is the other bound: the longest a session lives from the sign-in that
 * began it. The session records that moment as `chainStartedAt`, and
 *
 * - a session that is made with no `chainStartedAt` begins a chain now, and one that is made with
 *   one (the compatibility refresh, which replaces a session with a new one on the same sign-in)
 *   keeps it, so rotating never starts the clock again
 * - `expiresAt`, whether set at creation or renewed on use, is never later than `chainStartedAt`
 *   plus the maximum, so Better Auth itself finds the session expired when the time comes, on its
 *   own endpoints as well as on the Content API
 *
 * A session made before the field existed counts its chain from `createdAt`.
 */
import type { BetterAuthPlugin } from 'better-auth';
import type { Core } from '@strapi/types';

import { maxSessionLifespanMs } from '../../../config/session-lifetime';

type Plain = Record<string, unknown>;

const asDate = (value: unknown): Date | null => {
  if (value instanceof Date) {
    return value;
  }

  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? null : date;
  }

  return null;
};

/** `expiresAt` cut back to the end of the chain: the later of the two is never kept. */
const clamp = (expiresAt: unknown, startedAt: Date, maxMs: number): Date | undefined => {
  const requested = asDate(expiresAt);

  if (!requested) {
    return undefined;
  }

  return new Date(Math.min(requested.getTime(), startedAt.getTime() + maxMs));
};

export const sessionLifetime = (strapi: Core.Strapi): BetterAuthPlugin => ({
  id: 'session-lifetime',

  schema: {
    session: {
      fields: {
        chainStartedAt: { type: 'date', required: false, input: false },
      },
    },
  },

  init: () => ({
    options: {
      databaseHooks: {
        session: {
          create: {
            before(session: Plain) {
              const startedAt = asDate(session.chainStartedAt) ?? new Date();
              const expiresAt = clamp(session.expiresAt, startedAt, maxSessionLifespanMs(strapi));

              return Promise.resolve({
                data: { chainStartedAt: startedAt, ...(expiresAt ? { expiresAt } : {}) },
              });
            },
          },
          update: {
            // The renewal Better Auth makes when a session is used: the session it renews is the
            // one its endpoint just read, which carries the start of its chain
            before(data: Plain, context: unknown) {
              const current = (context as { context?: { session?: { session?: Plain } } } | null)
                ?.context?.session?.session;

              if (!current || data.expiresAt === undefined) {
                return Promise.resolve(undefined);
              }

              const startedAt = asDate(current.chainStartedAt) ?? asDate(current.createdAt);
              const expiresAt = startedAt
                ? clamp(data.expiresAt, startedAt, maxSessionLifespanMs(strapi))
                : undefined;

              return Promise.resolve(expiresAt ? { data: { expiresAt } } : undefined);
            },
          },
        },
      },
    },
  }),
});
