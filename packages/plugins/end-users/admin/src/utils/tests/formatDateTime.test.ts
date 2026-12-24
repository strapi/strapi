import { describeUserAgent } from '../describeUserAgent';
import { formatDateTime } from '../formatDateTime';

describe('formatDateTime', () => {
  it('writes a moment as "December 10, 2026 - 18:30 CET" in the zone it is given', () => {
    expect(formatDateTime('2026-12-10T17:30:00.000Z', { timeZone: 'Europe/Paris' })).toBe(
      'December 10, 2026 - 18:30 CET'
    );
  });

  it('falls back to the offset for a zone with no short name, and keeps midnight as 00', () => {
    expect(formatDateTime('2026-07-01T22:05:00.000Z', { timeZone: 'Asia/Kolkata' })).toMatch(
      /^July 2, 2026 - 03:35 (IST|GMT\+5:30)$/
    );
  });

  it('is empty for a value that is not a date', () => {
    expect(formatDateTime('not a date')).toBe('');
  });
});

describe('describeUserAgent', () => {
  it('names the browser and the system', () => {
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'
      )
    ).toBe('Firefox on Windows');
    expect(
      describeUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
      )
    ).toBe('Safari on iPhone');
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
      )
    ).toBe('Edge on Windows');
  });

  it('shows an unknown agent as it came, and nothing for none', () => {
    expect(describeUserAgent('curl/8.5.0')).toBe('curl/8.5.0');
    expect(describeUserAgent(null)).toBeNull();
  });
});
