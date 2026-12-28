import path from 'node:path';

import { runInServer, scaffoldServerScript, type App, type Server } from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

/**
 * `builder.addFixtures()` and `builder.sanitizedFixtures()` of the old suite, on a running server.
 * Scaffold the server script with `scaffoldFixtures(app)` in `setupApp`.
 */

const SCRIPT = 'fixtures';

export const scaffoldFixtures = (app: App) =>
  scaffoldServerScript(app, path.join(__dirname, '../server/fixtures.js'), SCRIPT);

// The tests read the fields they expect, like response bodies.
export type Fixture = Record<string, any>;

type FixtureInput = Record<string, unknown>;

/**
 * Write the fixtures in order, one row each (`strapi.db.query(uid).create`), components first:
 * an entry given as a function gets the rows created before it. Returns the rows, dates as
 * strings.
 */
export const createFixtures = async (
  server: Server,
  uid: UID.Schema,
  entries: Array<FixtureInput | ((created: Fixture[]) => FixtureInput)>
): Promise<Fixture[]> => {
  const created: Fixture[] = [];
  for (const entry of entries) {
    const data = typeof entry === 'function' ? entry(created) : entry;
    created.push(await runInServer<Fixture>(server, SCRIPT, 'create', { uid, data }));
  }
  return created;
};

/** The rows as the content API outputs them: private and password fields removed. */
export const sanitizeFixtures = (server: Server, uid: UID.Schema, entries: Fixture[]) =>
  runInServer<Fixture[]>(server, SCRIPT, 'sanitize', { uid, entries });
