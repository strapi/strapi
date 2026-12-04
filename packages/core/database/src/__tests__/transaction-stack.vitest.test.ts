import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { Database } from '..';
import { AcquireTimeoutError } from '../connection';

// The SQLite dialect resolves the filename to an absolute path, so use a real temporary file
const tempDbFile = () =>
  path.join(
    os.tmpdir(),
    `strapi-trx-stack-${process.pid}-${Math.random().toString(36).slice(2)}.db`
  );

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

const createDb = () =>
  new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: tempDbFile() },
      pool: { min: 0, max: 1 },
      acquireConnectionTimeout: 200,
    },
    settings: { migrations: { dir: os.tmpdir() } },
    logger: silentLogger,
  });

async function startTransactionFromCaller(db: Database) {
  const result = await db.transaction(async () => 'unreachable');
  return result;
}

describe('Database#transaction stack traces', () => {
  let db: Database | undefined;

  afterEach(async () => {
    await db?.destroy();
    db = undefined;
  });

  it('reports the code that waited for the transaction when the pool times out', async () => {
    db = createDb();
    // SQLite has a single connection: a transaction holds it until it ends
    const held = await db.connection.transaction();

    try {
      const error = (await startTransactionFromCaller(db).catch((e: Error) => e)) as Error;

      expect(error).toBeInstanceOf(AcquireTimeoutError);
      expect(error.name).toBe('AcquireTimeoutError');
      // raised by the pool's acquire timeout, with no frame of ours...
      expect(error.stack?.split('\n')[1]).toMatch(/connection[\\/]utils/);
      // ...until the caller frames are appended
      expect(error.stack).toContain('startTransactionFromCaller');
    } finally {
      await held.rollback();
    }
  });

  it('still runs a transaction normally', async () => {
    db = createDb();

    await expect(db.transaction(async () => 'done')).resolves.toBe('done');
  });
});
