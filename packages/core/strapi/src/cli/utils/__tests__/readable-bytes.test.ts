import { readableBytes } from '../helpers';

describe('readableBytes', () => {
  test('returns "0" for zero', () => {
    expect(readableBytes(0)).toBe('0');
  });

  test('formats bytes, kilobytes and megabytes', () => {
    expect(readableBytes(512)).toBe('512.0 B ');
    expect(readableBytes(1024)).toBe('1.0 KB');
    expect(readableBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  test('formats values between 0 and 1 as bytes instead of throwing', () => {
    expect(readableBytes(0.01)).toBe('0.0 B ');
    expect(readableBytes(0.5, 2)).toBe('0.50 B ');
  });

  test('keeps PB as the largest unit', () => {
    expect(readableBytes(1024 ** 6)).toBe('1024.0 PB');
  });

  test('pads the result to the requested width', () => {
    expect(readableBytes(1024, 1, 11)).toBe('     1.0 KB');
  });
});
