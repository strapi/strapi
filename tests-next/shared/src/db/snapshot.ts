import type { Server } from '../app/server';

/** Calls a test plugin route (`/api/tests…`) and fails on any non-2xx status, with its body. */
const call = async (server: Server, method: string, route: string, body?: unknown) => {
  const res = await fetch(`${server.url}/api/tests${route}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${method} /api/tests${route} failed: ${res.status} ${await res.text()}`);
  }
  return res.json() as Promise<Record<string, unknown>>;
};

/**
 * Snapshot the live SQLite database of a server (`VACUUM INTO`, about 15 ms). Take it once per
 * run, after the seed and the role logins, so the restored admin sessions keep tokens valid.
 */
export const snapshotDatabase = async (server: Server) => {
  await call(server, 'POST', '/db/snapshot');
};

/**
 * Restore the snapshot (SQLite only, about 20 ms): copies every table back without restarting
 * Strapi. It needs the schema of the snapshot: after a schema change (Content-Type Builder),
 * restoreApp() stops the server and copies the snapshot file back instead.
 *
 * It only resets the database. Strapi keeps running, so what lives outside it, or what Strapi
 * read from it once, stays as the previous spec left it. A spec that changes one of these resets
 * it itself:
 * - the login rate limits (`admin.rateLimit.enabled` and
 *   `plugin::users-permissions.ratelimit.enabled`, set with POST /api/tests/rate-limit);
 * - the calls the fake AI provider received (DELETE /api/tests/ai/calls);
 * - files in `public/uploads` (the upload rows go back, the files stay);
 * - webhooks, loaded into memory once at bootstrap;
 * - the cron jobs of scheduled releases, synced at bootstrap;
 * - the custom-order cache: which content types have custom order on (content-manager
 *   `custom-order` service). It is stale-while-revalidate: once it is 10 s old, the next read
 *   still answers from it and starts a refresh in the background, so the restored setting only
 *   shows on a read after that refresh ends. The move route also refreshes it right away when it
 *   finds custom order off for the content type.
 */
export const restoreDatabase = async (server: Server) => {
  await call(server, 'POST', '/db/restore');
};

/**
 * Writes the probe row (POST /api/tests/db/probe). `true` means the database didn't have it, so
 * a reset happened since the last write. Fails when the route answers an error.
 */
export const writeProbe = async (server: Server) => {
  const body = await call(server, 'POST', '/db/probe');
  if (typeof body.created !== 'boolean') {
    throw new Error(`POST /api/tests/db/probe returned no "created" flag: ${JSON.stringify(body)}`);
  }
  return body.created;
};
