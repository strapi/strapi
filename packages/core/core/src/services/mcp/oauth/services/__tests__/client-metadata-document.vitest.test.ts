import dns from 'node:dns';
import { describe, test, expect, vi, afterEach } from 'vitest';
import {
  createClientMetadataDocumentResolver,
  DEFAULT_METADATA_DOCUMENT_CACHE_TTL_MS,
  FAILED_METADATA_DOCUMENT_CACHE_TTL_MS,
  getCacheTtlMs,
  isPublicAddress,
  isValidClientIdMetadataDocumentUrl,
  looksLikeClientIdMetadataDocumentUrl,
  MAX_METADATA_DOCUMENT_CACHE_TTL_MS,
  MIN_METADATA_DOCUMENT_CACHE_TTL_MS,
  parseMetadataDocument,
  publicOnlyLookup,
} from '../client-metadata-document';

const CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata';

const makeDocument = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    client_id: CLIENT_ID,
    client_name: 'Claude',
    client_uri: 'https://claude.ai',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    ...overrides,
  });

describe('client ID metadata documents', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('looksLikeClientIdMetadataDocumentUrl', () => {
    test('matches URLs and not dynamically registered ids', () => {
      expect(looksLikeClientIdMetadataDocumentUrl(CLIENT_ID)).toBe(true);
      expect(looksLikeClientIdMetadataDocumentUrl('http://example.com/client')).toBe(true);
      expect(looksLikeClientIdMetadataDocumentUrl('aGVsbG8td29ybGQtY2xpZW50LWlk')).toBe(false);
    });
  });

  describe('isValidClientIdMetadataDocumentUrl', () => {
    test.each([
      CLIENT_ID,
      'https://example.com/client.json',
      'https://example.com/client?version=2',
      // An encoded backslash is not a separator: the path is fetched as written
      'https://example.com/a%5Cb/client',
      'https://example.com/caf%C3%A9',
      'https://example.com//client',
    ])('accepts %s', (url) => {
      expect(isValidClientIdMetadataDocumentUrl(url)).toBe(true);
    });

    test.each([
      ['plain http', 'http://example.com/client'],
      ['no path', 'https://example.com'],
      ['root path', 'https://example.com/'],
      ['fragment', 'https://example.com/client#x'],
      ['credentials', 'https://user:pass@example.com/client'],
      ['dot segment', 'https://example.com/a/../client'],
      ['encoded dot segment', 'https://example.com/a/%2e%2e/client'],
      ['single dot segment', 'https://example.com/./client'],
      // The URL parser reads a backslash as a slash, so these would fetch /client
      ['backslash dot segment', 'https://example.com/a\\..\\client'],
      ['backslash before the path', 'https://example.com\\client'],
      // The URL parser drops tabs and newlines, so these would fetch /client too
      ['tab inside a dot segment', 'https://example.com/a/.\t./client'],
      ['newline inside a dot segment', 'https://example.com/a/.\n./client'],
      ['tab in the host', 'https://exam\tple.com/client'],
      ['leading space', ' https://example.com/client'],
      ['trailing space', 'https://example.com/client '],
      ['space in the path', 'https://example.com/my client'],
      // Without the two slashes, the parser still reads a host and would fetch /x/client
      ['no slashes after the scheme', 'https:example.com/x//../client'],
      ['one slash after the scheme', 'https:/example.com/x//../client'],
      ['three slashes after the scheme', 'https:///example.com/client'],
      ['uppercase dot segment encoding', 'https://example.com/a/%2E%2E/client'],
      ['half-encoded dot segment', 'https://example.com/a/.%2e/client'],
      ['uppercase scheme', 'HTTPS://example.com/client'],
      ['uppercase host', 'https://Example.com/client'],
      ['explicit default port', 'https://example.com:443/client'],
      ['empty credentials', 'https://@example.com/client'],
      ['unencoded non-ASCII path', 'https://example.com/caf\u00e9'],
      ['empty fragment', 'https://example.com/client#'],
      ['explicit port', 'https://example.com:8443/client'],
      ['IPv4 literal', 'https://127.0.0.1/client'],
      ['IPv6 literal', 'https://[::1]/client'],
      ['too long', `https://example.com/${'a'.repeat(250)}`],
      ['not a URL', 'https://'],
    ])('rejects %s', (_label, url) => {
      expect(isValidClientIdMetadataDocumentUrl(url)).toBe(false);
    });
  });

  describe('isPublicAddress', () => {
    test.each(['8.8.8.8', '104.18.0.1', '2606:4700::1111'])('allows %s', (address) => {
      expect(isPublicAddress(address)).toBe(true);
    });

    test.each([
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      'not-an-ip',
    ])('refuses %s', (address) => {
      expect(isPublicAddress(address)).toBe(false);
    });
  });

  describe('publicOnlyLookup', () => {
    const mockLookup = (addresses: Array<{ address: string; family: number }>) =>
      vi
        .spyOn(dns, 'lookup')
        .mockImplementation(((
          _hostname: string,
          _options: unknown,
          callback: (...args: unknown[]) => void
        ) => callback(null, addresses)) as unknown as typeof dns.lookup);

    const lookup = (options: Record<string, unknown>) =>
      new Promise<unknown[]>((resolve) => {
        publicOnlyLookup('example.com', options as any, (...args: unknown[]) => resolve(args));
      });

    test('resolves a public address', async () => {
      mockLookup([{ address: '93.184.216.34', family: 4 }]);

      await expect(lookup({})).resolves.toEqual([null, '93.184.216.34', 4]);
    });

    test('returns every address when asked for all of them', async () => {
      const addresses = [
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800:220:1::1', family: 6 },
      ];
      mockLookup(addresses);

      await expect(lookup({ all: true })).resolves.toEqual([null, addresses]);
    });

    test('refuses a host when any resolved address is private', async () => {
      mockLookup([
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ]);

      const [error] = await lookup({});

      expect(error).toMatchObject({ code: 'ENOTPUBLIC' });
    });
  });

  describe('getCacheTtlMs', () => {
    test('defaults without Cache-Control', () => {
      expect(getCacheTtlMs(undefined)).toBe(DEFAULT_METADATA_DOCUMENT_CACHE_TTL_MS);
      expect(getCacheTtlMs('public')).toBe(DEFAULT_METADATA_DOCUMENT_CACHE_TTL_MS);
    });

    test('follows max-age within bounds', () => {
      expect(getCacheTtlMs('public, max-age=600')).toBe(600_000);
      expect(getCacheTtlMs('max-age=1')).toBe(MIN_METADATA_DOCUMENT_CACHE_TTL_MS);
      expect(getCacheTtlMs('max-age=99999999')).toBe(MAX_METADATA_DOCUMENT_CACHE_TTL_MS);
    });

    test('uses the minimum for no-store and no-cache', () => {
      expect(getCacheTtlMs('no-store')).toBe(MIN_METADATA_DOCUMENT_CACHE_TTL_MS);
      expect(getCacheTtlMs('private, no-cache')).toBe(MIN_METADATA_DOCUMENT_CACHE_TTL_MS);
    });
  });

  describe('parseMetadataDocument', () => {
    test('builds a public client from a valid document', () => {
      const result = parseMetadataDocument(CLIENT_ID, makeDocument());

      expect(result).toEqual({
        ok: true,
        client: expect.objectContaining({
          clientId: CLIENT_ID,
          clientSecretHash: null,
          name: 'Claude',
          clientUri: 'https://claude.ai',
          redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
          tokenEndpointAuthMethod: 'none',
          registrationSource: 'metadata-document',
        }),
      });
    });

    test('accepts a private_key_jwt client with a jwks_uri (ChatGPT)', () => {
      const result = parseMetadataDocument(
        CLIENT_ID,
        makeDocument({
          token_endpoint_auth_method: 'private_key_jwt',
          jwks_uri: 'https://claude.ai/oauth/jwks.json',
        })
      );

      expect(result).toMatchObject({
        ok: true,
        client: {
          tokenEndpointAuthMethod: 'private_key_jwt',
          tokenEndpointAuthMethods: ['private_key_jwt'],
          jwksUri: 'https://claude.ai/oauth/jwks.json',
        },
      });
    });

    test('allows every method in the intersection with token_endpoint_auth_methods_supported', () => {
      const result = parseMetadataDocument(
        CLIENT_ID,
        makeDocument({
          token_endpoint_auth_method: 'private_key_jwt',
          token_endpoint_auth_methods_supported: ['none', 'private_key_jwt', 'tls_client_auth'],
          jwks_uri: 'https://claude.ai/oauth/jwks.json',
        })
      );

      expect(result).toMatchObject({
        ok: true,
        client: {
          tokenEndpointAuthMethod: 'private_key_jwt',
          tokenEndpointAuthMethods: ['none', 'private_key_jwt'],
        },
      });
    });

    test('drops private_key_jwt without a usable jwks_uri but keeps none', () => {
      const result = parseMetadataDocument(
        CLIENT_ID,
        makeDocument({
          token_endpoint_auth_method: 'private_key_jwt',
          token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
          jwks_uri: 'http://claude.ai/oauth/jwks.json',
        })
      );

      expect(result).toMatchObject({
        ok: true,
        client: {
          tokenEndpointAuthMethod: 'none',
          tokenEndpointAuthMethods: ['none'],
          jwksUri: null,
        },
      });
    });

    test('drops private_key_jwt when the jwks_uri is one the URL parser would rewrite', () => {
      const result = parseMetadataDocument(
        CLIENT_ID,
        makeDocument({
          token_endpoint_auth_method: 'private_key_jwt',
          token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
          // Parsed as https://claude.ai/tenant/jwks.json
          jwks_uri: 'https:claude.ai/tenant//../jwks.json',
        })
      );

      expect(result).toMatchObject({
        ok: true,
        client: { tokenEndpointAuthMethods: ['none'], jwksUri: null },
      });
    });

    test('ignores grant types this server does not support (VS Code lists device_code)', () => {
      const result = parseMetadataDocument(
        CLIENT_ID,
        makeDocument({
          grant_types: [
            'authorization_code',
            'refresh_token',
            'urn:ietf:params:oauth:grant-type:device_code',
          ],
          application_type: 'native',
        })
      );

      expect(result).toMatchObject({
        ok: true,
        client: { grantTypes: ['authorization_code', 'refresh_token'] },
      });
    });

    test('defaults token_endpoint_auth_method to none', () => {
      const result = parseMetadataDocument(
        CLIENT_ID,
        makeDocument({ token_endpoint_auth_method: undefined })
      );

      expect(result.ok).toBe(true);
    });

    test.each([
      ['invalid JSON', '{'],
      ['an array', '[]'],
      ['a mismatched client_id', makeDocument({ client_id: 'https://evil.example/client' })],
      ['a client secret', makeDocument({ client_secret: 'shh' })],
      ['a secret auth method', makeDocument({ token_endpoint_auth_method: 'client_secret_basic' })],
      [
        'private_key_jwt without a jwks_uri',
        makeDocument({ token_endpoint_auth_method: 'private_key_jwt' }),
      ],
      [
        'no supported method in token_endpoint_auth_methods_supported',
        makeDocument({ token_endpoint_auth_methods_supported: ['tls_client_auth'] }),
      ],
      ['no redirect URIs', makeDocument({ redirect_uris: [] })],
      // eslint-disable-next-line no-script-url
      ['a dangerous redirect URI', makeDocument({ redirect_uris: ['javascript:alert(1)'] })],
      ['grant types without authorization_code', makeDocument({ grant_types: ['refresh_token'] })],
      ['response types without code', makeDocument({ response_types: ['token'] })],
    ])('rejects %s', (_label, body) => {
      expect(parseMetadataDocument(CLIENT_ID, body).ok).toBe(false);
    });
  });

  describe('createClientMetadataDocumentResolver', () => {
    const makeResolver = (fetchDocument = vi.fn(async () => ({ body: makeDocument() }))) => {
      let time = 1_000_000;
      const logger = { warn: vi.fn() };
      const resolve = createClientMetadataDocumentResolver({
        logger,
        fetchDocument,
        now: () => time,
      });

      return {
        resolve,
        fetchDocument,
        logger,
        advance(ms: number) {
          time += ms;
        },
      };
    };

    test('never fetches an invalid URL', async () => {
      const { resolve, fetchDocument } = makeResolver();

      await expect(resolve('https://127.0.0.1/client')).resolves.toBeNull();
      expect(fetchDocument).not.toHaveBeenCalled();
    });

    test('fetches and caches a valid document', async () => {
      const { resolve, fetchDocument, advance } = makeResolver();

      await expect(resolve(CLIENT_ID)).resolves.toMatchObject({ clientId: CLIENT_ID });
      await resolve(CLIENT_ID);
      expect(fetchDocument).toHaveBeenCalledTimes(1);

      advance(DEFAULT_METADATA_DOCUMENT_CACHE_TTL_MS + 1);
      await resolve(CLIENT_ID);
      expect(fetchDocument).toHaveBeenCalledTimes(2);
    });

    test('shares one fetch between concurrent lookups', async () => {
      const { resolve, fetchDocument } = makeResolver();

      await Promise.all([resolve(CLIENT_ID), resolve(CLIENT_ID), resolve(CLIENT_ID)]);

      expect(fetchDocument).toHaveBeenCalledTimes(1);
    });

    test('caches failures briefly and logs them', async () => {
      const fetchDocument = vi.fn(async () => {
        throw new Error('Unexpected status 404');
      });
      const { resolve, logger, advance } = makeResolver(fetchDocument);

      await expect(resolve(CLIENT_ID)).resolves.toBeNull();
      await expect(resolve(CLIENT_ID)).resolves.toBeNull();
      expect(fetchDocument).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Unexpected status 404'));

      advance(FAILED_METADATA_DOCUMENT_CACHE_TTL_MS + 1);
      await resolve(CLIENT_ID);
      expect(fetchDocument).toHaveBeenCalledTimes(2);
    });

    test('rejects an invalid document and logs why', async () => {
      const { resolve, logger } = makeResolver(
        vi.fn(async () => ({ body: makeDocument({ client_id: 'https://other.example/x' }) }))
      );

      await expect(resolve(CLIENT_ID)).resolves.toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('client_id does not match the document URL')
      );
    });
  });
});
