import { restoreSnapshotFile } from '../db/database';
import { restoreAppFiles } from './clone';
import type { App } from './generate';
import type { Server } from './server';

/**
 * Put a clone's server back to the state of its template after a test changed the schema in the
 * Content-Type Builder (which writes files under `src` and restarts Strapi): stop the server,
 * restore its schema folders from the template (restoreAppFiles) and its SQLite file from the
 * snapshot (restoreSnapshotFile), then start it again on the same port. It costs one server boot
 * (about 1.5 s locally), so the suites run it only after the tests that ask for it.
 */
export const restoreApp = async (server: Server, template: App) => {
  if (server.database.client !== 'sqlite') {
    throw new Error('restoreApp() restores a SQLite snapshot: it needs a SQLite server.');
  }
  await server.restart({
    beforeStart() {
      restoreAppFiles(template, server.app);
      restoreSnapshotFile(server.app);
    },
  });
};
