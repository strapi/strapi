import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { describe, test, expect, vi } from 'vitest';
import { CLIENT_ASSERTION_TYPE } from '../../constants';
import { authenticateClient } from '../../utils/client-authentication';
import { createClientAssertionVerifier, JWKS_REFETCH_INTERVAL_MS } from '../client-assertion';
import type { McpOAuthClient, McpOAuthClientStore } from '../client-store';

const CLIENT_ID = 'https://chatgpt.example/oauth/client.json';
const JWKS_URI = 'https://chatgpt.example/oauth/jwks.json';
const ISSUER = 'https://strapi.example';
const TOKEN_ENDPOINT = `${ISSUER}/mcp/oauth/token`;

const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

const toJwk = (key: crypto.KeyObject, kid: string) => ({
  ...(key.export({ format: 'jwk' }) as crypto.JsonWebKey),
  kid,
  use: 'sig',
});

const client: McpOAuthClient = {
  id: CLIENT_ID,
  clientId: CLIENT_ID,
  clientSecretHash: null,
  name: 'ChatGPT',
  redirectUris: ['https://chatgpt.example/cb'],
  tokenEndpointAuthMethod: 'private_key_jwt',
  tokenEndpointAuthMethods: ['private_key_jwt'],
  jwksUri: JWKS_URI,
  grantTypes: ['authorization_code', 'refresh_token'],
  responseTypes: ['code'],
  scope: null,
  clientUri: null,
  logoUri: null,
  registrationSource: 'metadata-document',
  lastGrantedAt: null,
};

const sign = (
  claims: Record<string, unknown> = {},
  {
    key = rsa.privateKey,
    kid = 'rsa-1',
    algorithm = 'RS256',
    // `null` signs without a kid (`undefined` would fall back to the default)
  }: { key?: crypto.KeyObject; kid?: string | null; algorithm?: jwt.Algorithm } = {}
) =>
  jwt.sign(
    {
      iss: CLIENT_ID,
      sub: CLIENT_ID,
      aud: TOKEN_ENDPOINT,
      jti: crypto.randomUUID(),
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claims,
    },
    key,
    { algorithm, ...(kid !== null ? { keyid: kid } : {}) }
  );

const makeVerifier = (
  keys: unknown[] = [toJwk(rsa.publicKey, 'rsa-1'), toJwk(ec.publicKey, 'ec-1')]
) => {
  let time = Date.now();
  let currentKeys = keys;
  const fetchDocument = vi.fn(async () => ({ body: JSON.stringify({ keys: currentKeys }) }));
  const verifier = createClientAssertionVerifier({
    getAudiences: () => [ISSUER, TOKEN_ENDPOINT],
    fetchDocument,
    now: () => time,
  });

  return {
    verifier,
    fetchDocument,
    advance(ms: number) {
      time += ms;
    },
    rotateKeys(next: unknown[]) {
      currentKeys = next;
    },
  };
};

describe('client assertion verifier', () => {
  test('accepts an RS256 assertion signed by a published key', async () => {
    const { verifier, fetchDocument } = makeVerifier();

    await expect(verifier.verify(client, sign())).resolves.toEqual({ ok: true });
    expect(fetchDocument).toHaveBeenCalledWith(JWKS_URI, expect.any(Object));
  });

  test('accepts an ES256 assertion and the issuer as audience', async () => {
    const { verifier } = makeVerifier();

    await expect(
      verifier.verify(
        client,
        sign({ aud: ISSUER }, { key: ec.privateKey, kid: 'ec-1', algorithm: 'ES256' })
      )
    ).resolves.toEqual({ ok: true });
  });

  test('uses the only key when the assertion has no kid', async () => {
    const { verifier } = makeVerifier([toJwk(rsa.publicKey, 'rsa-1')]);

    await expect(verifier.verify(client, sign({}, { kid: null }))).resolves.toEqual({
      ok: true,
    });
  });

  test('without a kid, picks the only key that fits the algorithm from a mixed key set', async () => {
    // One RSA key, one P-256 key and one P-384 key, none declaring `alg`
    const ec384 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
    const { verifier } = makeVerifier([
      toJwk(rsa.publicKey, 'rsa-1'),
      toJwk(ec.publicKey, 'ec-1'),
      toJwk(ec384.publicKey, 'ec-384'),
    ]);

    await expect(verifier.verify(client, sign({}, { kid: null }))).resolves.toEqual({
      ok: true,
    });
    await expect(
      verifier.verify(client, sign({}, { key: ec.privateKey, kid: null, algorithm: 'ES256' }))
    ).resolves.toEqual({ ok: true });
    await expect(
      verifier.verify(client, sign({}, { key: ec384.privateKey, kid: null, algorithm: 'ES384' }))
    ).resolves.toEqual({ ok: true });
  });

  test('without a kid, rejects when two keys fit the algorithm', async () => {
    const { verifier } = makeVerifier([
      toJwk(rsa.publicKey, 'rsa-1'),
      toJwk(other.publicKey, 'rsa-2'),
    ]);

    await expect(verifier.verify(client, sign({}, { kid: null }))).resolves.toMatchObject({
      ok: false,
      reason: expect.stringContaining('no signing key'),
    });
  });

  test('rejects a kid that names a key of another type than the algorithm needs', async () => {
    const { verifier } = makeVerifier();

    // An RS256 assertion pointing at the EC key: no key is selected, so nothing reaches the
    // signature check with a mismatched key.
    await expect(verifier.verify(client, sign({}, { kid: 'ec-1' }))).resolves.toEqual({
      ok: false,
      reason: `no signing key ec-1 in ${JWKS_URI}`,
    });
  });

  test.each([
    ['a wrong issuer', { iss: 'https://evil.example/client.json' }],
    ['a wrong subject', { sub: 'https://evil.example/client.json' }],
    ['a wrong audience', { aud: 'https://other.example/token' }],
    ['an expired assertion', { exp: Math.floor(Date.now() / 1000) - 120 }],
    ['an exp too far ahead', { exp: Math.floor(Date.now() / 1000) + 3600 }],
    ['a missing jti', { jti: undefined }],
  ])('rejects %s', async (_label, claims) => {
    const { verifier } = makeVerifier();

    await expect(verifier.verify(client, sign(claims))).resolves.toMatchObject({ ok: false });
  });

  test('rejects an assertion signed by an unpublished key', async () => {
    const { verifier } = makeVerifier();

    await expect(
      verifier.verify(client, sign({}, { key: other.privateKey }))
    ).resolves.toMatchObject({ ok: false });
  });

  test('rejects HMAC assertions', async () => {
    const { verifier } = makeVerifier();
    const hmac = jwt.sign(
      {
        iss: CLIENT_ID,
        sub: CLIENT_ID,
        aud: TOKEN_ENDPOINT,
        jti: 'x',
        exp: Date.now() / 1000 + 60,
      },
      'shared-secret',
      { algorithm: 'HS256', keyid: 'rsa-1' }
    );

    await expect(verifier.verify(client, hmac)).resolves.toMatchObject({
      ok: false,
      reason: expect.stringContaining('HS256'),
    });
  });

  test('refuses a replayed assertion', async () => {
    const { verifier } = makeVerifier();
    const assertion = sign();

    await expect(verifier.verify(client, assertion)).resolves.toEqual({ ok: true });
    await expect(verifier.verify(client, assertion)).resolves.toMatchObject({
      ok: false,
      reason: 'the assertion was already used',
    });
  });

  test('refetches the key set for an unknown kid, at most once per interval', async () => {
    const { verifier, fetchDocument, advance, rotateKeys } = makeVerifier([
      toJwk(rsa.publicKey, 'rsa-1'),
    ]);
    await verifier.verify(client, sign());

    rotateKeys([toJwk(other.publicKey, 'rsa-2')]);
    const rotated = () => sign({}, { key: other.privateKey, kid: 'rsa-2' });

    await expect(verifier.verify(client, rotated())).resolves.toMatchObject({ ok: false });
    expect(fetchDocument).toHaveBeenCalledTimes(1);

    advance(JWKS_REFETCH_INTERVAL_MS);
    await expect(verifier.verify(client, rotated())).resolves.toEqual({ ok: true });
    expect(fetchDocument).toHaveBeenCalledTimes(2);
  });
});

describe('authenticateClient with client assertions', () => {
  const makeCtx = (body: Record<string, unknown>, header: Record<string, string> = {}) =>
    ({ request: { body, header } }) as any;

  const makeStore = (found: McpOAuthClient | null = client) =>
    ({
      findByClientId: vi.fn().mockResolvedValue(found),
      verifySecret: vi.fn().mockReturnValue(false),
    }) as unknown as McpOAuthClientStore;

  test('authenticates with a valid assertion, deriving client_id from sub', async () => {
    const { verifier } = makeVerifier();
    const store = makeStore();

    const result = await authenticateClient(
      makeCtx({ client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: sign() }),
      store,
      { clientAssertions: verifier }
    );

    expect(result).toEqual({ authenticated: true, client });
    expect(store.findByClientId).toHaveBeenCalledWith(CLIENT_ID);
  });

  test('rejects an invalid assertion and logs why', async () => {
    const { verifier } = makeVerifier();
    const logger = { warn: vi.fn() };

    const result = await authenticateClient(
      makeCtx({
        client_assertion_type: CLIENT_ASSERTION_TYPE,
        client_assertion: sign({}, { key: other.privateKey }),
      }),
      makeStore(),
      { clientAssertions: verifier, logger }
    );

    expect(result).toMatchObject({ authenticated: false, error: 'invalid_client' });
    expect(logger.warn).toHaveBeenCalled();
  });

  test('rejects an assertion from a client not allowed to use private_key_jwt', async () => {
    const { verifier } = makeVerifier();

    const result = await authenticateClient(
      makeCtx({ client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: sign() }),
      makeStore({ ...client, tokenEndpointAuthMethod: 'none', tokenEndpointAuthMethods: ['none'] }),
      { clientAssertions: verifier }
    );

    expect(result).toMatchObject({ authenticated: false, error: 'invalid_client' });
  });

  test('rejects an unsupported assertion type', async () => {
    const result = await authenticateClient(
      makeCtx({ client_assertion_type: 'urn:example:saml', client_assertion: sign() }),
      makeStore(),
      { clientAssertions: makeVerifier().verifier }
    );

    expect(result).toMatchObject({ authenticated: false, error: 'invalid_client' });
  });

  test('rejects mixing an assertion with Basic credentials', async () => {
    const basic = `Basic ${Buffer.from(`${encodeURIComponent(CLIENT_ID)}:secret`).toString('base64')}`;

    const result = await authenticateClient(
      makeCtx(
        { client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: sign() },
        { authorization: basic }
      ),
      makeStore(),
      { clientAssertions: makeVerifier().verifier }
    );

    expect(result).toMatchObject({ authenticated: false, error: 'invalid_request' });
  });

  test('requires an assertion from a private_key_jwt-only client', async () => {
    const result = await authenticateClient(makeCtx({ client_id: CLIENT_ID }), makeStore(), {
      clientAssertions: makeVerifier().verifier,
    });

    expect(result).toMatchObject({ authenticated: false, error: 'invalid_client' });
  });

  test('lets a client allowed both methods authenticate as a public client', async () => {
    const both = {
      ...client,
      tokenEndpointAuthMethods: ['none', 'private_key_jwt'],
    } as McpOAuthClient;

    const result = await authenticateClient(makeCtx({ client_id: CLIENT_ID }), makeStore(both));

    expect(result).toEqual({ authenticated: true, client: both });
  });
});
