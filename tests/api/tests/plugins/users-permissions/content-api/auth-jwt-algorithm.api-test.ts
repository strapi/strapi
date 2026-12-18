import crypto from 'node:crypto';

import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, test } from 'vitest';
import { scaffoldPlugin, stopAllServers, type Server } from '@strapi/tests-shared';

import { createClient, setupApp } from '../../../helpers';

type DecodedToken = { header: jwt.JwtHeader; payload: jwt.JwtPayload } | null;

const decodeComplete = (token: string) => jwt.decode(token, { complete: true }) as DecodedToken;

const makeRSAKeys = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
};

describe('Content API JWT Algorithm Configuration (refresh mode)', () => {
  const user = {
    username: 'algo-user',
    email: 'algo-user@strapi.io',
    password: 'Test1234',
  };

  // One server per test, each booted with its own Users & Permissions config
  const startWithConfig = async (name: string, config: Record<string, unknown>) => {
    const { server } = await setupApp({
      name: `up-jwt-algorithm-${name}`,
      scaffold(app) {
        scaffoldPlugin(app, 'users-permissions', { config });
      },
      seed: { users: [user] },
    });
    return server;
  };

  const login = (server: Server) =>
    createClient(server, { prefix: '/api/auth' }).post('/local', {
      body: { identifier: user.email, password: user.password },
    });

  afterEach(stopAllServers);

  test('Defaults to HS256 when no algorithm configured', async () => {
    const server = await startWithConfig('default', {
      jwtManagement: 'refresh',
      // Ensure a secret exists for HS algorithms
      jwtSecret: 'test-secret',
    });

    const res = await login(server);

    expect(res.status).toBe(200);
    const token = res.body.jwt;
    expect(typeof token).toBe('string');
    const decoded = decodeComplete(token);
    expect(decoded && decoded.header && decoded.header.alg).toBe('HS256');
  });

  test('Uses configured symmetric algorithm (HS384)', async () => {
    const server = await startWithConfig('hs384', {
      jwtManagement: 'refresh',
      jwtSecret: 'test-secret',
      jwt: {
        algorithm: 'HS384',
        issuer: 'up-hs-issuer',
        audience: 'up-hs-aud',
      },
    });

    const res = await login(server);

    expect(res.status).toBe(200);
    const token = res.body.jwt;
    const decoded = decodeComplete(token);
    expect(decoded && decoded.header && decoded.header.alg).toBe('HS384');
    expect(decoded && decoded.payload && decoded.payload.iss).toBe('up-hs-issuer');
    expect(decoded && decoded.payload && decoded.payload.aud).toBe('up-hs-aud');
  });

  test('Uses configured asymmetric algorithm (RS256)', async () => {
    const { publicKey, privateKey } = makeRSAKeys();

    const server = await startWithConfig('rs256', {
      jwtManagement: 'refresh',
      jwt: {
        algorithm: 'RS256',
        privateKey,
        publicKey,
        issuer: 'up-rs-issuer',
        audience: 'up-rs-aud',
      },
    });

    const res = await login(server);

    expect(res.status).toBe(200);
    const token = res.body.jwt;
    const decoded = decodeComplete(token);
    expect(decoded && decoded.header && decoded.header.alg).toBe('RS256');
    expect(decoded && decoded.payload && decoded.payload.iss).toBe('up-rs-issuer');
    expect(decoded && decoded.payload && decoded.payload.aud).toBe('up-rs-aud');

    const verified = jwt.verify(token, publicKey, {
      algorithms: ['RS256'],
      issuer: 'up-rs-issuer',
      audience: 'up-rs-aud',
    });
    expect(verified && (verified as jwt.JwtPayload).type).toBe('access');
  });
});
