import { describe, test, expect, vi, afterEach } from 'vitest';

import destroy from '../destroy';

describe('admin destroy', () => {
  afterEach(() => {
    // @ts-expect-error - test cleanup
    delete global.strapi;
  });

  test('waits for in-flight two-factor notices before clearing the permission providers', async () => {
    const order: string[] = [];
    let releaseNotices: (() => void) | undefined;
    const settlePendingNotices = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseNotices = () => {
            order.push('notices settled');
            resolve();
          };
        })
    );
    const clear = (name: string) =>
      vi.fn(async () => {
        order.push(name);
      });

    global.strapi = {
      admin: {
        services: {
          mfa: { settlePendingNotices },
          permission: {
            conditionProvider: { clear: clear('conditions cleared') },
            actionProvider: { clear: clear('actions cleared') },
          },
        },
      },
    } as any;

    const destroying = destroy();
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    expect(settlePendingNotices).toHaveBeenCalled();
    expect(order).toEqual([]);

    releaseNotices!();
    await destroying;

    expect(order).toEqual(['notices settled', 'conditions cleared', 'actions cleared']);
  });
});
