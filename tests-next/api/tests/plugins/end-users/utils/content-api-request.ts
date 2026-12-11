import { vi } from 'vitest';
import type { Server } from '@strapi/tests-shared';

import { createClient, type Response } from '../../../helpers';

/**
 * A response as the old suite's `rq` gave it: `statusCode` next to `status`, and the headers as a
 * plain object, so a header that is not there reads `undefined` and `set-cookie` is a list. The
 * long files of the content API keep their request calls as they were, through this adapter.
 */
export interface Res {
  status: number;
  statusCode: number;
  headers: Record<string, any>;
  body: any;
}

export interface RqOptions {
  body?: unknown;
  /** A header given as `undefined` is not sent */
  headers?: Record<string, string | undefined>;
  /** The query string, in the bracket format Strapi parses (`{ locale: ['en', 'fr'] }`) */
  qs?: Record<string, unknown>;
}

const toRes = (res: Response): Res => {
  const headers: Record<string, any> = {};

  res.headers.forEach((value, name) => {
    headers[name] = value;
  });

  const cookies = res.headers.getSetCookie();

  if (cookies.length > 0) {
    headers['set-cookie'] = cookies;
  }

  return { status: res.status, statusCode: res.status, headers, body: res.body };
};

/** `rq.get(url, { headers, qs })`, `rq.post(url, { body, headers })`: no path prefix, no token */
export const createRq = (
  getServer: Server | (() => Server),
  { token, prefix = '' }: { token?: string; prefix?: string } = {}
) => {
  const send =
    (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE') =>
    async (url: string, { body, headers, qs }: RqOptions = {}): Promise<Res> =>
      toRes(
        await createClient(typeof getServer === 'function' ? getServer() : getServer, {
          token,
          prefix,
        }).request(url, {
          method,
          body,
          headers: Object.fromEntries(
            Object.entries(headers ?? {}).filter(
              (entry): entry is [string, string] => entry[1] !== undefined
            )
          ),
          query: qs,
        })
      );

  return {
    get: send('GET'),
    post: send('POST'),
    put: send('PUT'),
    patch: send('PATCH'),
    delete: send('DELETE'),
  };
};

export type Rq = ReturnType<typeof createRq>;

/** `name=value` of the cookie with this name, as a client sends it back. */
export const cookieOf = (res: Res, name: string): string => {
  const cookies = (res.headers['set-cookie'] ?? []) as string[];

  return cookies.find((cookie) => cookie.startsWith(`${name}=`))?.split(';')[0] as string;
};

/** What `until` throws when the time is up, so a caller can tell it from an error of the check */
const NOT_YET = 'not yet';

/**
 * Polls `check` until it answers something other than `false`, `null` or `undefined`, and gives
 * that answer back. Fails with `what` once `timeout` ms have gone by, so a test that waits for an
 * event ends on a message that names it.
 */
export const until = async <T>(
  check: () => T | Promise<T>,
  { what = 'the condition', timeout = 5000, interval = 20 } = {}
): Promise<NonNullable<T>> => {
  try {
    return await vi.waitFor(
      async () => {
        const found = await check();

        if (found === false || found === null || found === undefined) {
          throw new Error(NOT_YET);
        }

        return found as NonNullable<T>;
      },
      { timeout, interval }
    );
  } catch (error) {
    if (error instanceof Error && error.message === NOT_YET) {
      throw new Error(`Timed out after ${timeout} ms waiting for ${what}`);
    }

    throw error;
  }
};
