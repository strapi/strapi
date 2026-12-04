import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach, afterAll } from 'vitest';

import { Database } from '../index';

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

const dbFile = path.join(
  os.tmpdir(),
  `strapi-connection-function-${process.pid}-${Math.random().toString(36).slice(2)}.db`
);

const connectionSettings = { filename: dbFile };

afterAll(() => {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    rmSync(`${dbFile}${suffix}`, { force: true });
  }
});

/**
 * A real SQLite database configured with a connection function, which is only resolved (and
 * the driver only opened) on first use, as for any client.
 */
const createDatabase = () => {
  let calls = 0;

  const db = new Database({
    connection: {
      client: 'sqlite',
      async connection() {
        calls += 1;
        return { ...connectionSettings };
      },
      pool: { min: 0, max: 1 },
    },
    settings: { migrations: { dir: os.tmpdir() } },
    logger: silentLogger,
  });

  return { db, getCalls: () => calls };
};

describe('Database#init with a connection function', () => {
  let db: Database | undefined;

  afterEach(async () => {
    await db?.destroy();
    db = undefined;
  });

  it('resolves the connection function so the connection settings are available after init', async () => {
    const created = createDatabase();
    db = created.db;

    // nothing is opened before init
    expect(db.connection.native).toBeUndefined();
    expect(created.getCalls()).toBe(0);

    await db.init({ models: [] });

    expect(db.connection.settings).toMatchObject(connectionSettings);
    expect(db.connection.native).toBeDefined();
    expect(created.getCalls()).toBe(1);
  });

  it('resolves the connection function once for concurrent first uses', async () => {
    const created = createDatabase();
    db = created.db;

    await Promise.all([db.connection.ready(), db.connection.ready(), db.execute('select 1')]);

    expect(created.getCalls()).toBe(1);
  });

  it('returns the connection it opens to the pool', async () => {
    db = createDatabase().db;

    await db.init({ models: [] });
    await db.execute('select 1');

    expect(db.connection.poolState()).toMatchObject({ used: 0, pending: 0 });
  });

  it('can be destroyed after init', async () => {
    const { db: created } = createDatabase();

    await created.init({ models: [] });

    await expect(created.destroy()).resolves.toBeUndefined();
    await expect(created.execute('select 1')).rejects.toThrow(/destroy/);
  });
});
