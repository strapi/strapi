import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import type { LookupFunction } from 'node:net';
import {
  METADATA_DOCUMENT_TOKEN_ENDPOINT_AUTH_METHODS,
  SUPPORTED_GRANT_TYPES,
  SUPPORTED_RESPONSE_TYPES,
  type TokenEndpointAuthMethod,
} from '../constants';
import { parseClientMetadata } from '../utils/client-metadata';
import type { McpOAuthClient } from './client-store';

/**
 * OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document, the
 * client registration method the MCP spec prefers over RFC 7591): the client_id is an https
 * URL, and the authorization server fetches the client's metadata from it. Nothing is stored;
 * the client is resolved again (through a short cache) each time it is used.
 */

/**
 * The client_id ends up in varchar(255) columns (authorization codes) and session metadata.
 */
export const MAX_CLIENT_ID_URL_LENGTH = 255;

/**
 * The draft recommends a small limit: a metadata document is a few hundred bytes.
 */
export const MAX_METADATA_DOCUMENT_BYTES = 5 * 1024;

export const METADATA_DOCUMENT_FETCH_TIMEOUT_MS = 5000;

export const DEFAULT_METADATA_DOCUMENT_CACHE_TTL_MS = 5 * 60 * 1000;
export const MIN_METADATA_DOCUMENT_CACHE_TTL_MS = 60 * 1000;
export const MAX_METADATA_DOCUMENT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Failed fetches are cached briefly so an unknown URL cannot be used to hammer a host. */
export const FAILED_METADATA_DOCUMENT_CACHE_TTL_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 500;

/**
 * True when the client_id has the shape of a metadata document URL. Clients registered
 * through RFC 7591 get random base64url ids, which never contain "://".
 */
export const looksLikeClientIdMetadataDocumentUrl = (clientId: string): boolean =>
  /^https?:\/\//i.test(clientId);

/**
 * URL rules of the draft (§3): https, a path component, no dot segments, no fragment, no
 * credentials. On top of that the URL must be written exactly as the URL parser writes it
 * back (so the id is the URL that gets fetched), and explicit ports and IP literals are
 * refused (SSRF). The same rules apply to a client's `jwks_uri`, which is fetched the same
 * way.
 */
export const isValidClientIdMetadataDocumentUrl = (clientId: string): boolean => {
  if (clientId.length > MAX_CLIENT_ID_URL_LENGTH) {
    return false;
  }

  // The URL parser (the one the fetch uses too) rewrites these before it resolves the path:
  // it reads a backslash as a slash, drops tabs and newlines, and trims surrounding spaces
  // and control characters. With any of them, the URL fetched could differ from the id
  // checked below.
  const isRewrittenByUrlParser = (char: string) =>
    char === '\\' || char <= ' ' || char === '\u007f';

  if ([...clientId].some(isRewrittenByUrlParser)) {
    return false;
  }

  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }

  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== '' ||
    clientId.includes('#') ||
    url.port !== '' ||
    net.isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0
  ) {
    return false;
  }

  // The fetch goes to the URL as the parser writes it back, so the id must already be that
  // exact string. This refuses everything the parser would rewrite: dot segments (plain or
  // percent-encoded), a missing or extra slash after the scheme ("https:host/a//../b" would
  // fetch "/a/b"), an uppercase scheme or host, an explicit ":443", unencoded characters.
  if (url.href !== clientId) {
    return false;
  }

  return url.pathname !== '/';
};

// Two lists: a BlockList also matches IPv4 addresses against IPv4-mapped IPv6 rules, so the
// ::ffff:0:0/96 rule would block every IPv4 address if both families shared one list.
const blockedIpv4 = new net.BlockList();
const blockedIpv6 = new net.BlockList();
[
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].forEach(([address, prefix]) => blockedIpv4.addSubnet(address as string, prefix as number));
[
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
].forEach(([address, prefix]) =>
  blockedIpv6.addSubnet(address as string, prefix as number, 'ipv6')
);

/**
 * True for addresses a metadata document may be fetched from: anything but loopback, private,
 * link-local (cloud metadata endpoints), multicast, and other reserved ranges.
 */
export const isPublicAddress = (address: string): boolean => {
  const family = net.isIP(address);

  if (family === 4) {
    return !blockedIpv4.check(address, 'ipv4');
  }

  if (family === 6) {
    return !blockedIpv6.check(address, 'ipv6');
  }

  return false;
};

/**
 * DNS lookup that refuses non-public addresses. Used as the socket's lookup function, so the
 * check applies to the address actually connected to (no DNS rebinding window).
 */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      (callback as (...args: unknown[]) => void)(error);
      return;
    }

    const list = addresses as dns.LookupAddress[];
    const blocked = list.find((entry) => !isPublicAddress(entry.address));

    if (list.length === 0 || blocked) {
      const refusal = Object.assign(
        new Error(`Refusing to fetch a client metadata document from ${hostname}`),
        { code: 'ENOTPUBLIC' }
      );
      (callback as (...args: unknown[]) => void)(refusal);
      return;
    }

    if ((options as dns.LookupOptions).all) {
      (callback as (...args: unknown[]) => void)(null, list);
      return;
    }

    (callback as (...args: unknown[]) => void)(null, list[0].address, list[0].family);
  });
};

export interface FetchedMetadataDocument {
  body: string;
  cacheControl?: string;
}

export type FetchMetadataDocument = (
  url: string,
  options?: { maxBytes?: number }
) => Promise<FetchedMetadataDocument>;

/**
 * Fetches a metadata document: GET over https, public addresses only, no redirects, bounded
 * size and time. The time limit is both an idle timeout and a deadline for the whole request.
 */
export const fetchMetadataDocument: FetchMetadataDocument = (
  url,
  { maxBytes = MAX_METADATA_DOCUMENT_BYTES } = {}
) =>
  new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        lookup: publicOnlyLookup,
        timeout: METADATA_DOCUMENT_FETCH_TIMEOUT_MS,
        headers: { accept: 'application/json', 'user-agent': 'Strapi-MCP-OAuth' },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`Unexpected status ${response.statusCode}`));
          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;

        response.on('data', (chunk: Buffer) => {
          size += chunk.length;

          if (size > maxBytes) {
            request.destroy(new Error('Document is too large'));
            return;
          }

          chunks.push(chunk);
        });
        response.on('end', () => {
          const cacheControl = response.headers['cache-control'];
          resolve({
            body: Buffer.concat(chunks).toString('utf8'),
            ...(typeof cacheControl === 'string' ? { cacheControl } : {}),
          });
        });
        response.on('error', reject);
      }
    );

    // The `timeout` option only fires when the socket sits idle, so a host that trickles one
    // byte every few seconds would never trip it. This deadline caps the whole exchange
    // (lookup, connect, headers, body).
    const deadline = setTimeout(
      () => request.destroy(new Error('Request timed out')),
      METADATA_DOCUMENT_FETCH_TIMEOUT_MS
    );
    request.on('close', () => clearTimeout(deadline));
    request.on('timeout', () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
  });

/**
 * Cache lifetime from the response's Cache-Control, clamped to [1 minute, 24 hours].
 */
export const getCacheTtlMs = (cacheControl: string | undefined): number => {
  if (cacheControl === undefined) {
    return DEFAULT_METADATA_DOCUMENT_CACHE_TTL_MS;
  }

  if (/(^|,)\s*(no-store|no-cache)\s*(,|$)/i.test(cacheControl)) {
    return MIN_METADATA_DOCUMENT_CACHE_TTL_MS;
  }

  const maxAge = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i.exec(cacheControl);

  if (maxAge === null) {
    return DEFAULT_METADATA_DOCUMENT_CACHE_TTL_MS;
  }

  return Math.min(
    MAX_METADATA_DOCUMENT_CACHE_TTL_MS,
    Math.max(MIN_METADATA_DOCUMENT_CACHE_TTL_MS, Number(maxAge[1]) * 1000)
  );
};

export type ParsedMetadataDocument =
  { ok: true; client: McpOAuthClient } | { ok: false; reason: string };

const SECRET_FIELDS = ['client_secret', 'client_secret_expires_at'];

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

/**
 * Validates a fetched document (draft §4): JSON object, `client_id` equal to the URL it was
 * fetched from, no shared secret, and the same metadata rules as dynamic registration.
 *
 * Token endpoint authentication is "none" (public client) or "private_key_jwt" (signed
 * assertion, verified against the document's `jwks_uri`). When the document also lists the
 * non-standard plural `token_endpoint_auth_methods_supported` (ChatGPT does), the client may
 * use any method in the intersection with ours; OpenAI's docs ask servers to accept the
 * whole intersection and reject anything outside it.
 */
export const parseMetadataDocument = (clientId: string, body: string): ParsedMetadataDocument => {
  let document: unknown;
  try {
    document = JSON.parse(body);
  } catch {
    return { ok: false, reason: 'the document is not valid JSON' };
  }

  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    return { ok: false, reason: 'the document is not a JSON object' };
  }

  const metadata = document as Record<string, unknown>;

  if (metadata.client_id !== clientId) {
    return { ok: false, reason: 'client_id does not match the document URL' };
  }

  if (SECRET_FIELDS.some((field) => field in metadata)) {
    return { ok: false, reason: 'the document must not contain a client secret' };
  }

  const parsed = parseClientMetadata(metadata, {
    defaultAuthMethod: 'none',
    ignoreUnsupportedTypes: true,
    allowedAuthMethods: METADATA_DOCUMENT_TOKEN_ENDPOINT_AUTH_METHODS,
  });

  if (!parsed.ok) {
    return { ok: false, reason: parsed.description };
  }

  const declaredMethods = isStringArray(metadata.token_endpoint_auth_methods_supported)
    ? metadata.token_endpoint_auth_methods_supported
    : [parsed.metadata.tokenEndpointAuthMethod];

  let methods = METADATA_DOCUMENT_TOKEN_ENDPOINT_AUTH_METHODS.filter((method) =>
    declaredMethods.includes(method)
  ) as TokenEndpointAuthMethod[];

  const jwksUri =
    typeof metadata.jwks_uri === 'string' && isValidClientIdMetadataDocumentUrl(metadata.jwks_uri)
      ? metadata.jwks_uri
      : null;

  if (methods.includes('private_key_jwt') && jwksUri === null) {
    // Without a fetchable key set an assertion can never be verified.
    methods = methods.filter((method) => method !== 'private_key_jwt');

    if (parsed.metadata.tokenEndpointAuthMethod === 'private_key_jwt' && methods.length === 0) {
      return { ok: false, reason: 'private_key_jwt requires a valid https jwks_uri' };
    }
  }

  if (methods.length === 0) {
    return { ok: false, reason: 'no supported token endpoint authentication method' };
  }

  return {
    ok: true,
    client: {
      id: clientId,
      clientId,
      clientSecretHash: null,
      name: parsed.metadata.name ?? null,
      redirectUris: parsed.metadata.redirectUris,
      tokenEndpointAuthMethod: methods.includes(parsed.metadata.tokenEndpointAuthMethod)
        ? parsed.metadata.tokenEndpointAuthMethod
        : methods[0],
      tokenEndpointAuthMethods: methods,
      jwksUri: methods.includes('private_key_jwt') ? jwksUri : null,
      grantTypes: [...SUPPORTED_GRANT_TYPES],
      responseTypes: [...SUPPORTED_RESPONSE_TYPES],
      scope: parsed.metadata.scope ?? null,
      clientUri: parsed.metadata.clientUri ?? null,
      logoUri: parsed.metadata.logoUri ?? null,
      registrationSource: 'metadata-document',
      lastGrantedAt: null,
    },
  };
};

export type ClientMetadataDocumentResolver = (clientId: string) => Promise<McpOAuthClient | null>;

interface CacheEntry {
  client: McpOAuthClient | null;
  expiresAt: number;
}

export const createClientMetadataDocumentResolver = ({
  logger,
  fetchDocument = fetchMetadataDocument,
  now = Date.now,
}: {
  logger: { warn(message: string): void };
  fetchDocument?: FetchMetadataDocument;
  now?: () => number;
}): ClientMetadataDocumentResolver => {
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<McpOAuthClient | null>>();

  const store = (clientId: string, client: McpOAuthClient | null, ttlMs: number) => {
    cache.delete(clientId);

    if (cache.size >= MAX_CACHE_ENTRIES) {
      // Map iteration order is insertion order: drop the oldest entry.
      cache.delete(cache.keys().next().value as string);
    }

    cache.set(clientId, { client, expiresAt: now() + ttlMs });
  };

  const load = async (clientId: string): Promise<McpOAuthClient | null> => {
    try {
      const { body, cacheControl } = await fetchDocument(clientId);
      const parsed = parseMetadataDocument(clientId, body);

      if (!parsed.ok) {
        logger.warn(`[MCP] Rejected client metadata document ${clientId}: ${parsed.reason}`);
        store(clientId, null, FAILED_METADATA_DOCUMENT_CACHE_TTL_MS);
        return null;
      }

      store(clientId, parsed.client, getCacheTtlMs(cacheControl));
      return parsed.client;
    } catch (error) {
      logger.warn(
        `[MCP] Could not fetch client metadata document ${clientId}: ${(error as Error).message}`
      );
      store(clientId, null, FAILED_METADATA_DOCUMENT_CACHE_TTL_MS);
      return null;
    }
  };

  return async (clientId) => {
    if (!isValidClientIdMetadataDocumentUrl(clientId)) {
      return null;
    }

    const cached = cache.get(clientId);

    if (cached !== undefined && cached.expiresAt > now()) {
      return cached.client;
    }

    const pending = inFlight.get(clientId);

    if (pending !== undefined) {
      return pending;
    }

    const promise = load(clientId).finally(() => inFlight.delete(clientId));
    inFlight.set(clientId, promise);

    return promise;
  };
};
