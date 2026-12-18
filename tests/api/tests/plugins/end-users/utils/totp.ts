/* eslint-disable no-bitwise -- the dynamic truncation of RFC 4226 is bit arithmetic */
import { createHmac } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const decodeBase32 = (input: string) => {
  const bits = [...input.replace(/=+$/, '')]
    .map((char) => ALPHABET.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  const bytes: number[] = [];

  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(parseInt(bits.slice(index, index + 8), 2));
  }

  return Buffer.from(bytes);
};

/**
 * The current time-based one-time code (RFC 6238: HMAC-SHA1, 30 seconds, 6 digits) for the secret
 * of an `otpauth://` URI, such as the one `/two-factor/enable` answers with. `periodOffset` moves
 * the code that many 30-second periods: -1 is the one the app showed a period ago.
 */
export const totpFromUri = (uri: string, periodOffset = 0): string => {
  const secret = new URL(uri).searchParams.get('secret');

  if (!secret) {
    throw new Error(`No secret in ${uri}`);
  }

  const counter = Buffer.alloc(8);

  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30) + periodOffset));

  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;

  return String(code).padStart(6, '0');
};

const PERIOD_MS = 30_000;
/** What a server answering slowly still has to find the period unchanged: a loaded machine takes seconds */
const SETTLED_MS = 8000;

/**
 * `totpFromUri`, for a code that has to reach the server while it is still accepted. The server
 * accepts one period of drift either way, so the code of the period before this one is good only
 * until this period ends: sent from its last seconds it arrives a period late and is refused, which
 * is what a machine running many apps at once does to it. It waits for the next period first when
 * less than eight seconds are left. Every other offset is good for the whole period or never.
 */
export const settledTotpFromUri = async (uri: string, periodOffset = 0): Promise<string> => {
  const left = PERIOD_MS - (Date.now() % PERIOD_MS);

  if (periodOffset === -1 && left < SETTLED_MS) {
    await new Promise((resolve) => {
      setTimeout(resolve, left + 50);
    });
  }

  return totpFromUri(uri, periodOffset);
};
