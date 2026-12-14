import { createLocalStrapiDestinationProvider } from '../index';

const createProvider = () => {
  const provider = createLocalStrapiDestinationProvider({
    getStrapi: async () => ({}) as any,
    strategy: 'restore',
    restore: {},
  });

  const enable = jest.fn();
  const destroy = jest.fn(async () => undefined);
  provider.strapi = {
    db: { lifecycles: { enable } },
    destroy,
  } as any;

  return { provider, enable, destroy };
};

const nextTurn = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

describe('local destination close', () => {
  test('waits for commit to settle before re-enabling lifecycles and destroying when the commit fails', async () => {
    const { provider, enable, destroy } = createProvider();
    let rejectCommit: (error: Error) => void = () => undefined;
    const commit = new Promise<void>((_resolve, reject) => {
      rejectCommit = reject;
    });
    provider.transaction = {
      commit: () => commit,
    } as any;

    const closing = provider.close();
    await nextTurn();
    expect(enable).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();

    rejectCommit(new Error('commit failed'));
    await expect(closing).rejects.toThrow('commit failed');
    expect(enable).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  test('waits for commit to settle before re-enabling lifecycles and destroying after a successful commit', async () => {
    const { provider, enable, destroy } = createProvider();
    let resolveCommit: () => void = () => undefined;
    const commit = new Promise<void>((resolve) => {
      resolveCommit = resolve;
    });
    provider.transaction = {
      commit: () => commit,
    } as any;

    const closing = provider.close();
    await nextTurn();
    expect(enable).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();

    resolveCommit();
    await expect(closing).resolves.toBeUndefined();
    expect(enable).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  test('falls back to end() when a custom transaction does not implement commit()', async () => {
    const { provider, enable, destroy } = createProvider();
    const end = jest.fn(() => true);
    provider.transaction = {
      attach: jest.fn(),
      end,
      rollback: jest.fn(),
    };

    await expect(provider.close()).resolves.toBeUndefined();
    expect(end).toHaveBeenCalledTimes(1);
    expect(enable).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
