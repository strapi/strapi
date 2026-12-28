import type { Server } from '@strapi/tests-shared';

/**
 * Turns the login rate limits (admin, and Users & Permissions) on or off in the running server,
 * through the test plugin (`POST /api/tests/rate-limit`). They are off by default. They live in
 * the server, not in the database: a reset doesn't turn them off, so a test that turns them on
 * turns them off again in `afterEach`.
 */
export const setRateLimits = async (server: Server, enabled: boolean) => {
  const res = await fetch(`${server.url}/api/tests/rate-limit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) {
    throw new Error(`POST /api/tests/rate-limit failed: ${res.status} ${await res.text()}`);
  }
};
