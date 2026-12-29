import crypto from 'node:crypto';
import { describe, test, expect } from 'vitest';

import { hmacSha256Hex, sha256Hex, timingSafeEqualString } from '../hash';

describe('hash utilities', () => {
  test('sha256Hex is the hex sha256 of the UTF-8 value', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    expect(sha256Hex('é')).toBe(crypto.createHash('sha256').update('é', 'utf8').digest('hex'));
  });

  test('hmacSha256Hex joins the parts with a NUL, as the trusted-device binding always did', () => {
    const expected = crypto
      .createHmac('sha256', 'secret')
      .update('label\0', 'utf8')
      .update('value', 'utf8')
      .digest('hex');

    expect(hmacSha256Hex('secret', 'label', 'value')).toBe(expected);
  });

  test('hmacSha256Hex separates parts, so moving a boundary changes the value', () => {
    expect(hmacSha256Hex('secret', 'ab', 'c')).not.toBe(hmacSha256Hex('secret', 'a', 'bc'));
    expect(hmacSha256Hex('secret', 'label', 'x')).not.toBe(hmacSha256Hex('other', 'label', 'x'));
  });

  test('timingSafeEqualString compares whole strings and refuses a length mismatch', () => {
    expect(timingSafeEqualString('abc', 'abc')).toBe(true);
    expect(timingSafeEqualString('abc', 'abd')).toBe(false);
    expect(timingSafeEqualString('abc', 'abcd')).toBe(false);
    expect(timingSafeEqualString('', '')).toBe(true);
  });
});
