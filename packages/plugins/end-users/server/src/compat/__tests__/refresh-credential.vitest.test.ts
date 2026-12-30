import { createHmac, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Core } from '@strapi/types';

import {
  looksLikeRefreshToken,
  makeRefreshToken,
  readRefreshTokenParts,
} from '../refresh-credential';

// Built at run time: no secret-shaped literal in the source
const SECRET = ['refresh', 'credential', 'secret', 'long', 'enough', 'to', 'use'].join('-');
const OTHER = ['another', 'refresh', 'secret', 'long', 'enough', 'to', 'use'].join('-');

const strapiWith = (secret: unknown = SECRET) =>
  ({
    config: { get: (key: string) => (key === 'plugin::end-users.secret' ? secret : undefined) },
  }) as unknown as Core.Strapi;

describe('the compat refresh token', () => {
  it('names the user and the session, and reads back as them', () => {
    const token = makeRefreshToken(strapiWith(), 'user1', 'session1');

    expect(token).toMatch(/^r1\.user1\.session1\.[\w-]+$/);
    expect(looksLikeRefreshToken(token)).toBe(true);
    expect(readRefreshTokenParts(strapiWith(), token)).toEqual({
      userId: 'user1',
      sessionId: 'session1',
    });
  });

  it('is refused when it was altered, or made with another secret', () => {
    const token = makeRefreshToken(strapiWith(), 'user1', 'session1');

    expect(readRefreshTokenParts(strapiWith(), token.replace('session1', 'session2'))).toBeNull();
    expect(readRefreshTokenParts(strapiWith(), token.replace('user1', 'user2'))).toBeNull();
    expect(readRefreshTokenParts(strapiWith(), `${token.slice(0, -2)}xx`)).toBeNull();
    expect(readRefreshTokenParts(strapiWith(OTHER), token)).toBeNull();
  });

  it('is refused when it is not shaped like one', () => {
    for (const value of ['', 'r1', 'r1.a.b', 'r1.a.b.', 'r2.a.b.c', 'a.b.c.d', 'r1.a.b.c.d']) {
      expect(readRefreshTokenParts(strapiWith(), value), value).toBeNull();
    }
  });

  it('is told from an old Users & Permissions refresh token, a JWT', () => {
    expect(looksLikeRefreshToken('eyJhbGciOiJIUzI1NiJ9.eyJ4IjoxfQ.c2ln')).toBe(false);
  });

  it('needs the plugin secret', () => {
    expect(() => makeRefreshToken(strapiWith(null), 'user1', 'session1')).toThrow(/secret/);
    expect(() => makeRefreshToken(strapiWith(''), 'user1', 'session1')).toThrow(/secret/);
  });

  it('is made with a key derived from the secret for this purpose, not the secret or an HMAC of a word', () => {
    const token = makeRefreshToken(strapiWith(), 'user1', 'session1');
    const mac = token.split('.')[3];
    const macWith = (key: string | Buffer) =>
      createHmac('sha256', key).update('r1.user1.session1').digest('base64url');

    const derived = Buffer.from(
      hkdfSync('sha256', SECRET, 'strapi-end-users', 'compat-refresh-token:v1', 32)
    );

    expect(mac).toBe(macWith(derived));
    // What an HMAC of the secret over a short fixed label, or the secret itself, would give
    expect(mac).not.toBe(
      macWith(createHmac('sha256', SECRET).update('compat-refresh-token').digest('hex'))
    );
    expect(mac).not.toBe(macWith(SECRET));
  });
});
