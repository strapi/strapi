import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Database } from '..';

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

const tempDbFile = () =>
  path.join(
    os.tmpdir(),
    `strapi-after-create-${process.pid}-${Math.random().toString(36).slice(2)}.db`
  );

describe('pool afterCreate', () => {
  let db: Database | undefined;

  afterEach(async () => {
    await db?.destroy();
    db = undefined;
  });

  it('rejects the query when initializing a new connection fails', async () => {
    db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: tempDbFile() },
        useNullAsDefault: true,
        acquireConnectionTimeout: 2000,
      },
      settings: { migrations: { dir: os.tmpdir() } },
      logger: silentLogger,
    });

    const error = new Error('terminating connection due to administrator command');
    vi.spyOn(db.dialect, 'initialize').mockRejectedValueOnce(error);
    const destroyRawConnection = vi.spyOn(db.connection.client, 'destroyRawConnection');

    await expect(db.connection.raw('select 1')).rejects.toThrow(
      'terminating connection due to administrator command'
    );

    // knex does not close a connection whose afterCreate failed, so it must not be left open
    expect(destroyRawConnection).toHaveBeenCalledTimes(1);

    // the pool recovers: the next query gets a fresh, initialized connection
    await expect(db.connection.raw('select 1')).resolves.toBeDefined();
  });
});
