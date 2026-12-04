import { describe, it, expect, vi } from 'vitest';

import { createConnection } from '../connection';
import type { ConnectionConfig, PoolConfig } from '../connection';

type AfterCreate = NonNullable<PoolConfig['afterCreate']>;

const passThrough: AfterCreate = (conn, done) => done(null, conn);

const createUserConfig = (afterCreate: AfterCreate): ConnectionConfig => ({
  client: 'sqlite',
  connection: { filename: ':memory:' },
  pool: { min: 0, max: 1, afterCreate },
});

describe('createConnection', () => {
  it('does not write a strapi hook into the pool config it was given', async () => {
    const userAfterCreate = vi.fn(passThrough);
    const userConfig = createUserConfig(userAfterCreate);

    const connection = createConnection(userConfig, { onConnect: vi.fn() });
    await connection.execute('SELECT 1');

    expect(userConfig.pool?.afterCreate).toBe(userAfterCreate);

    await connection.destroy();
  });

  it('runs only its own strapi hook when several connections share one config', async () => {
    const userAfterCreate = vi.fn(passThrough);
    const firstStrapiHook = vi.fn();
    const secondStrapiHook = vi.fn();
    const userConfig = createUserConfig(userAfterCreate);

    const first = createConnection(userConfig, { onConnect: firstStrapiHook });
    const second = createConnection(userConfig, { onConnect: secondStrapiHook });

    // sqlite opens its single connection on first use
    expect(firstStrapiHook).not.toHaveBeenCalled();
    expect(secondStrapiHook).not.toHaveBeenCalled();

    await first.execute('SELECT 1');
    await second.execute('SELECT 1');

    expect(firstStrapiHook).toHaveBeenCalledTimes(1);
    expect(secondStrapiHook).toHaveBeenCalledTimes(1);
    expect(firstStrapiHook.mock.calls[0][0]).toBe(first.native);
    expect(secondStrapiHook.mock.calls[0][0]).toBe(second.native);
    // the user's afterCreate runs once per native connection, after strapi's hook
    expect(userAfterCreate).toHaveBeenCalledTimes(2);
    expect(userAfterCreate.mock.calls.map(([conn]) => conn)).toEqual([first.native, second.native]);

    await first.destroy();
    await second.destroy();
  });

  it('runs the strapi hook before the user afterCreate, and fails the connection on error', async () => {
    const order: string[] = [];
    const userConfig = createUserConfig((conn, done) => {
      order.push('user');
      done(null, conn);
    });

    const connection = createConnection(userConfig, {
      async onConnect(_native, run) {
        order.push('strapi');
        await run('pragma foreign_keys = on');
      },
    });
    await connection.execute('SELECT 1');

    expect(order).toEqual(['strapi', 'user']);
    await connection.destroy();

    const failing = createConnection(
      createUserConfig((conn, done) => done(new Error('afterCreate failed'), conn))
    );
    await expect(failing.execute('SELECT 1')).rejects.toThrow('afterCreate failed');
    await failing.destroy();
  });
});
