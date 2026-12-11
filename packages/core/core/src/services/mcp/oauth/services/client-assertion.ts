import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Algorithm, JwtPayload } from 'jsonwebtoken';
import { CLIENT_ASSERTION_SIGNING_ALGS } from '../constants';
import {
  fetchMetadataDocument,
  getCacheTtlMs,
  FAILED_METADATA_DOCUMENT_CACHE_TTL_MS,
  type FetchMetadataDocument,
} from './client-metadata-document';
import type { McpOAuthClient } from './client-store';

/**
 * private_key_jwt client authentication (RFC 7523 §2.2 / §3, OpenID Connect Core §9) for
 * client ID metadata document clients. The client signs a short-lived JWT with a private key
 * whose public half it publishes at the `jwks_uri` of its metadata document.
 */

/** A key set is a handful of public keys. */
export const MAX_JWKS_BYTES = 16 * 1024;

/** Assertions must be short-lived: `exp` at most this far in the future. */
export const MAX_CLIENT_ASSERTION_LIFETIME_S = 5 * 60;

export const CLIENT_ASSERTION_CLOCK_TOLERANCE_S = 30;

/** An unknown `kid` refetches the key set (key rotation), at most this often per URL. */
export const JWKS_REFETCH_INTERVAL_MS = 60 * 1000;

const MAX_JWKS_CACHE_ENTRIES = 100;
const MAX_SEEN_ASSERTIONS = 10_000;

export type ClientAssertionResult = { ok: true } | { ok: false; reason: string };

export interface ClientAssertionVerifier {
  verify(client: McpOAuthClient, assertion: string): Promise<ClientAssertionResult>;
}

interface JwksCacheEntry {
  keys: crypto.JsonWebKey[] | null;
  fetchedAt: number;
  expiresAt: number;
}

const parseJwks = (body: string): crypto.JsonWebKey[] | null => {
  try {
    const parsed = JSON.parse(body) as { keys?: unknown };

    return Array.isArray(parsed.keys)
      ? (parsed.keys.filter(
          (key) => typeof key === 'object' && key !== null
        ) as crypto.JsonWebKey[])
      : null;
  } catch {
    return null;
  }
};

/** The curve each ECDSA algorithm signs with (RFC 7518 §3.4). */
const EC_CURVES = new Map([
  ['ES256', 'P-256'],
  ['ES384', 'P-384'],
  ['ES512', 'P-521'],
]);

/**
 * True when the key can verify a signature of this algorithm: an EC key on the algorithm's
 * curve for ES*, an RSA key for RS* and PS*.
 */
const keyFitsAlgorithm = (key: crypto.JsonWebKey, alg: string): boolean => {
  const curve = EC_CURVES.get(alg);

  if (curve !== undefined) {
    return key.kty === 'EC' && key.crv === curve;
  }

  return /^(RS|PS)\d+$/.test(alg) && key.kty === 'RSA';
};

/**
 * Picks the verification key: by `kid` when the assertion names one, otherwise the only
 * signing key of the set that fits the assertion's algorithm. Keys of another type or curve,
 * or restricted to another use or algorithm, never match.
 */
const selectKey = (
  keys: crypto.JsonWebKey[],
  kid: string | undefined,
  alg: string
): crypto.JsonWebKey | undefined => {
  const candidates = keys.filter(
    (key) =>
      keyFitsAlgorithm(key, alg) &&
      (key.use === undefined || key.use === 'sig') &&
      (key.alg === undefined || key.alg === alg)
  );

  if (kid !== undefined) {
    return candidates.find((key) => key.kid === kid);
  }

  return candidates.length === 1 ? candidates[0] : undefined;
};

export const createClientAssertionVerifier = ({
  getAudiences,
  fetchDocument = fetchMetadataDocument,
  now = Date.now,
}: {
  /** Accepted `aud` values: the issuer and the endpoints that authenticate clients. */
  getAudiences: () => string[];
  fetchDocument?: FetchMetadataDocument;
  now?: () => number;
}): ClientAssertionVerifier => {
  const jwksCache = new Map<string, JwksCacheEntry>();
  /** `${clientId} ${jti}` → expiry (ms) of assertions already used, to refuse replays. */
  const seenAssertions = new Map<string, number>();

  const loadJwks = async (jwksUri: string): Promise<crypto.JsonWebKey[] | null> => {
    let entry: JwksCacheEntry;

    try {
      const { body, cacheControl } = await fetchDocument(jwksUri, { maxBytes: MAX_JWKS_BYTES });
      const keys = parseJwks(body);
      entry = {
        keys,
        fetchedAt: now(),
        expiresAt:
          now() +
          (keys === null ? FAILED_METADATA_DOCUMENT_CACHE_TTL_MS : getCacheTtlMs(cacheControl)),
      };
    } catch {
      entry = {
        keys: null,
        fetchedAt: now(),
        expiresAt: now() + FAILED_METADATA_DOCUMENT_CACHE_TTL_MS,
      };
    }

    jwksCache.delete(jwksUri);
    if (jwksCache.size >= MAX_JWKS_CACHE_ENTRIES) {
      jwksCache.delete(jwksCache.keys().next().value as string);
    }
    jwksCache.set(jwksUri, entry);

    return entry.keys;
  };

  const getKey = async (
    jwksUri: string,
    kid: string | undefined,
    alg: string
  ): Promise<crypto.JsonWebKey | undefined> => {
    const cached = jwksCache.get(jwksUri);
    const keys =
      cached !== undefined && cached.expiresAt > now() ? cached.keys : await loadJwks(jwksUri);
    const key = keys === null ? undefined : selectKey(keys, kid, alg);

    if (key !== undefined) {
      return key;
    }

    // Unknown kid: the client may have rotated its keys. Refetch, but not on every request.
    const entry = jwksCache.get(jwksUri);
    if (entry !== undefined && now() - entry.fetchedAt >= JWKS_REFETCH_INTERVAL_MS) {
      const refreshed = await loadJwks(jwksUri);
      return refreshed === null ? undefined : selectKey(refreshed, kid, alg);
    }

    return undefined;
  };

  const rememberAssertion = (key: string, expiresAtMs: number): boolean => {
    const current = now();

    if ((seenAssertions.get(key) ?? 0) > current) {
      return false;
    }

    if (seenAssertions.size >= MAX_SEEN_ASSERTIONS) {
      for (const [seenKey, expiry] of seenAssertions) {
        if (expiry <= current) {
          seenAssertions.delete(seenKey);
        }
      }
      if (seenAssertions.size >= MAX_SEEN_ASSERTIONS) {
        seenAssertions.delete(seenAssertions.keys().next().value as string);
      }
    }

    seenAssertions.set(key, expiresAtMs);
    return true;
  };

  return {
    async verify(client, assertion) {
      if (!client.jwksUri) {
        return { ok: false, reason: 'the client has no jwks_uri' };
      }

      const decoded = jwt.decode(assertion, { complete: true });

      if (decoded === null || typeof decoded.payload !== 'object') {
        return { ok: false, reason: 'the assertion is not a JWT' };
      }

      const { alg, kid } = decoded.header;

      if (!(CLIENT_ASSERTION_SIGNING_ALGS as readonly string[]).includes(alg)) {
        return { ok: false, reason: `unsupported assertion algorithm ${alg}` };
      }

      const jwk = await getKey(client.jwksUri, kid, alg);

      if (jwk === undefined) {
        return { ok: false, reason: `no signing key ${kid ?? '(no kid)'} in ${client.jwksUri}` };
      }

      let payload: JwtPayload;
      try {
        const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
        payload = jwt.verify(assertion, key, {
          algorithms: [alg as Algorithm],
          issuer: client.clientId,
          subject: client.clientId,
          audience: getAudiences() as [string, ...string[]],
          clockTolerance: CLIENT_ASSERTION_CLOCK_TOLERANCE_S,
          clockTimestamp: Math.floor(now() / 1000),
        }) as JwtPayload;
      } catch (error) {
        return { ok: false, reason: (error as Error).message };
      }

      if (typeof payload.exp !== 'number') {
        return { ok: false, reason: 'the assertion has no exp' };
      }

      if (
        payload.exp - Math.floor(now() / 1000) >
        MAX_CLIENT_ASSERTION_LIFETIME_S + CLIENT_ASSERTION_CLOCK_TOLERANCE_S
      ) {
        return { ok: false, reason: 'the assertion expires too far in the future' };
      }

      if (typeof payload.jti !== 'string' || payload.jti.length === 0 || payload.jti.length > 256) {
        return { ok: false, reason: 'the assertion has no valid jti' };
      }

      if (!rememberAssertion(`${client.clientId} ${payload.jti}`, payload.exp * 1000 + 60_000)) {
        return { ok: false, reason: 'the assertion was already used' };
      }

      return { ok: true };
    },
  };
};
