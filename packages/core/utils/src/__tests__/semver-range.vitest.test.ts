import { describe, it, expect } from 'vitest';

import { normalizeXRanges } from '../semver-range';

describe('normalizeXRanges', () => {
  it.each([
    ['18.x.0', '18.x'],
    ['18.*.0', '18.x'],
    ['v18.x.0', '18.x'],
    ['18.x.0-beta.1', '18.x'],
    ['>=18.x.0', '>=18.x'],
    ['>= 18.x.0', '>= 18.x'],
    ['18.x.0||19.x.0', '18.x || 19.x'],
    ['18.x.0\t', '18.x'],
    ['x.1.0', 'x'],
    ['>=1.x.0 <2.x.0', '>=1.x <2.x'],
  ])('rewrites %j as %j', (range, expected) => {
    expect(normalizeXRanges(range)).toBe(expected);
  });

  it.each(['^18.0.0', '18.2.0', '18.x', '18.0.x', 'latest', 'npm:react@18', '1.x.2.3', '1.2.x.0'])(
    'leaves %j unchanged',
    (range) => {
      expect(normalizeXRanges(range)).toBe(range);
    }
  );

  it('runs in linear time on long input', () => {
    const start = Date.now();

    normalizeXRanges(`${' '.repeat(200_000)}!`);
    normalizeXRanges(`x${'-'.repeat(200_000)}!`);

    expect(Date.now() - start).toBeLessThan(1000);
  });
});
