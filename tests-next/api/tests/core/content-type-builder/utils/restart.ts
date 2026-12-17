import http from 'node:http';

import { expect, vi } from 'vitest';
import { scaffoldConfig, type App, type Server } from '@strapi/tests-shared';

import { createAdminClient, SUPER_ADMIN } from '../../../helpers';
import { asRq, type Rq } from '../../content-manager/utils/rq';

/**
 * The old tests restarted the Strapi of their own process after each Content-Type Builder write.
 * Here the server restarts by itself after a write the Content-Type Builder saved: read the boot
 * id before the write, then wait for another one.
 */

/**
 * The id of the running boot, or `undefined` while the server restarts. Plain `http` with no
 * keep-alive: `fetch` on a socket the stopping worker resets can throw outside the request.
 */
export const bootId = (server: Server): Promise<string | undefined> =>
  new Promise((resolve) => {
    const req = http.get(
      `${server.url}/api/tests/boot`,
      { agent: false, timeout: 2_000 },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            resolve((JSON.parse(body) as { bootId?: string }).bootId);
          } catch {
            resolve(undefined);
          }
        });
        res.on('error', () => resolve(undefined));
      }
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(undefined));
  });

/** Waits for a boot other than `previousBootId`, then returns a new admin `rq`. */
export const waitForRestart = async (
  server: Server,
  previousBootId: string | undefined
): Promise<Rq> => {
  expect(previousBootId).toEqual(expect.any(String));
  await vi.waitFor(
    async () => {
      const current = await bootId(server);
      expect(current).toEqual(expect.any(String));
      expect(current).not.toBe(previousBootId);
    },
    { timeout: 30_000, interval: 100 }
  );
  return asRq(await createAdminClient(server, SUPER_ADMIN));
};

/**
 * Checks that the server keeps the boot `previousBootId` for `duration` ms. A restart after a file
 * change starts within a few hundred ms: the watcher sees the change at once, and the test apps
 * have no TypeScript to compile.
 */
export const expectNoRestart = async (
  server: Server,
  previousBootId: string | undefined,
  duration = 2_000
) => {
  expect(previousBootId).toEqual(expect.any(String));
  const end = Date.now() + duration;

  while (Date.now() < end) {
    expect(await bootId(server), 'the server restarted').toBe(previousBootId);
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
};

/** An admin `rq` for the super admin, the old `createAuthRequest`. */
export const createAdminRq = async (server: Server): Promise<Rq> =>
  asRq(await createAdminClient(server, SUPER_ADMIN));

/**
 * Only the Content-Type Builder restarts the server. A test that changes these files itself
 * would restart it in the middle of the next requests.
 */
export const ignoreSchemaFileChanges = (app: App) =>
  scaffoldConfig(app, 'admin', {
    watchIgnoreFiles: [
      '**/src/api/**',
      '**/src/components/**',
      '**/src/content-structure/**',
      '**/database/migrations/**',
    ],
  });
