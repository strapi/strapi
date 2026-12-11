import { afterEach, describe, expect, test, vi } from 'vitest';

import { base32Decode, generateTotp, timeLeftInStep, totpFor } from '../totp';

describe('test-side TOTP', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // RFC 6238 Appendix B, SHA-1: the 6-digit code is the last six digits of the 8-digit value.
  test.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [20000000000, '65353130'],
  ])('matches the RFC 6238 vector at %i', (timestamp, eight) => {
    const secret = Buffer.from('12345678901234567890', 'ascii');
    expect(generateTotp({ secret, timestamp, digits: 8 })).toBe(eight);
    expect(generateTotp({ secret, timestamp })).toBe(eight.slice(-6));
  });

  test('decodes base32 as pasted from an authenticator app', () => {
    expect(base32Decode('mzxw 6ytb oi').toString('ascii')).toBe('foobar');
  });

  test('totpFor gives the code of the current step or of an earlier one', () => {
    // base32 of the RFC 6238 SHA-1 secret, at the vector of 1111111109 s (step 37037036)
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    vi.useFakeTimers({ now: 1111111109 * 1000 });
    expect(totpFor(secret)).toBe('081804');
    vi.setSystemTime((1111111109 + 30) * 1000);
    expect(totpFor(secret, { stepsAgo: 1 })).toBe('081804');
  });

  test('timeLeftInStep waits for the next step only when the current one is about to end', async () => {
    vi.useFakeTimers({ now: (30 * 1000 + 10) * 1000 });
    let done = false;
    const early = timeLeftInStep(5).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    await early;

    vi.setSystemTime((30 * 1000 + 27) * 1000);
    done = false;
    const late = timeLeftInStep(5).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1100);
    expect(done).toBe(true);
    await late;
  });
});
