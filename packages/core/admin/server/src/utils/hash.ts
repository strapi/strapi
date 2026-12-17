import crypto from 'node:crypto';

/**
 * The hashes the admin stores of server-generated secrets: two-factor challenge, step-up and
 * trusted-device tokens, passkey ceremony challenges and invitation tokens. sha256, not bcrypt:
 * 256 bits of CSPRNG output leave nothing for a slow hash to protect (recovery codes, which carry
 * 50, are bcrypted).
 */
export const sha256Hex = (value: string): string =>
  crypto.createHash('sha256').update(value, 'utf8').digest('hex');

/**
 * HMAC-SHA256 of `parts`, each followed by a NUL so that no two different part lists hash the
 * same input, keyed with `secret`. The first part is meant to be a fixed label naming the use,
 * so a key shared by several uses never yields the same value for two of them.
 */
export const hmacSha256Hex = (secret: string, ...parts: string[]): string => {
  const hmac = crypto.createHmac('sha256', secret);
  parts.forEach((part, index) => {
    hmac.update(part, 'utf8');
    if (index < parts.length - 1) {
      hmac.update('\0', 'utf8');
    }
  });
  return hmac.digest('hex');
};

/** Compares two strings in time independent of where they differ. False on a length mismatch. */
export const timingSafeEqualString = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};
