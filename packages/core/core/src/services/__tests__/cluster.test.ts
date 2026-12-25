import { workerCount } from '../cluster';

describe('cluster worker count', () => {
  test.each([
    [1, 1],
    [2, 1],
    [4, 3],
    [8, 7],
    [16, 15],
  ])('automatic selection for capacity %i gives %i', (capacity, expected) => {
    expect(workerCount(0, capacity)).toBe(expected);
  });

  test('preserves an explicit count', () => {
    expect(workerCount(5, 2)).toBe(5);
  });

  test.each([-1, 1.5, NaN, Infinity])('rejects %s', (value) => {
    expect(() => workerCount(value)).toThrow('server.cluster.workers');
  });
});
