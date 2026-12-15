import { describe, it, expect, vi } from 'vitest';
import { mapSequentially } from '../sequential-map';

describe('mapSequentially', () => {
  it('returns an empty array for empty input', async () => {
    const mapper = vi.fn();

    await expect(mapSequentially([], mapper)).resolves.toEqual([]);
    expect(mapper).not.toHaveBeenCalled();
  });

  it('runs items one at a time in order', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const order: number[] = [];

    const results = await mapSequentially([1, 2, 3] as const, async (item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(item);

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
      });

      inFlight -= 1;
      return item * 10;
    });

    expect(maxInFlight).toBe(1);
    expect(order).toEqual([1, 2, 3]);
    expect(results).toEqual([10, 20, 30]);
  });

  it('short-circuits on the first error', async () => {
    const mapper = vi
      .fn<(_item: number) => Promise<number>>()
      .mockResolvedValueOnce(10)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(30);

    await expect(mapSequentially([1, 2, 3], mapper)).rejects.toThrow('boom');
    expect(mapper).toHaveBeenCalledTimes(2);
  });
});
