import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldDependency, scaffoldPlugin, stopAllServers } from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

type CorsConfig = boolean | { origin: string | string[]; credentials?: boolean };

let ctx: TestApp;

const createStrapiInstanceWithCorsConfig = async (name: string, corsConfig?: CorsConfig) => {
  ctx = await setupApp({
    name,
    scaffold(app) {
      scaffoldDependency(app, '@strapi/plugin-graphql');
      if (corsConfig !== undefined) {
        scaffoldPlugin(app, 'graphql', { config: { apolloServer: { cors: corsConfig } } });
      }
    },
    seed: {},
  });
};

const preflight = async (origin: string) => {
  const res = await fetch(`${ctx.server.url}/graphql`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    headers[name] = value;
  });
  return { statusCode: res.status, headers };
};

describe('Test GraphQL Plugin CORS Configuration', () => {
  describe('CORS enabled by default (undefined config)', () => {
    beforeAll(async () => {
      await createStrapiInstanceWithCorsConfig('graphql-cors-default');
    });

    afterAll(stopAllServers);

    test('CORS headers are present with default config (undefined)', async () => {
      const res = await preflight('https://example.com');

      expect(res.statusCode).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBeDefined();
    });

    test('CORS allows all origins by default', async () => {
      const res = await preflight('https://example.com');

      expect(res.statusCode).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('https://example.com');
    });
  });

  describe('CORS disabled (cors: false)', () => {
    beforeAll(async () => {
      await createStrapiInstanceWithCorsConfig('graphql-cors-disabled', false);
    });

    afterAll(stopAllServers);

    test('CORS headers are still present from global middleware when GraphQL CORS is disabled', async () => {
      const res = await preflight('https://example.com');

      expect(res.statusCode).toBe(204);
      // GraphQL plugin doesn't add CORS middleware when cors: false, but global CORS still applies
      expect(res.headers['access-control-allow-origin']).toBeDefined();
      // Global CORS allows all origins
      expect(res.headers['access-control-allow-origin']).toBe('https://example.com');
    });
  });

  describe('CORS enabled with boolean true', () => {
    beforeAll(async () => {
      await createStrapiInstanceWithCorsConfig('graphql-cors-enabled', true);
    });

    afterAll(stopAllServers);

    test('CORS headers are present when enabled with boolean true', async () => {
      const res = await preflight('https://example.com');

      expect(res.statusCode).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBeDefined();
    });
  });

  describe('CORS with custom origin configuration', () => {
    beforeAll(async () => {
      await createStrapiInstanceWithCorsConfig('graphql-cors-custom-origin', {
        origin: 'https://allowed-origin.com',
        credentials: true,
      });
    });

    afterAll(stopAllServers);

    test('CORS allows configured origin with credentials', async () => {
      const res = await preflight('https://allowed-origin.com');

      expect(res.statusCode).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('https://allowed-origin.com');
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });
  });

  describe('CORS with multiple allowed origins', () => {
    beforeAll(async () => {
      await createStrapiInstanceWithCorsConfig('graphql-cors-multiple-origins', {
        origin: ['https://origin1.com', 'https://origin2.com'],
      });
    });

    afterAll(stopAllServers);

    test('CORS allows both configured origins', async () => {
      // Test first origin
      const res1 = await preflight('https://origin1.com');
      expect(res1.statusCode).toBe(204);
      expect(res1.headers['access-control-allow-origin']).toBe('https://origin1.com');

      // Test second origin
      const res2 = await preflight('https://origin2.com');
      expect(res2.statusCode).toBe(204);
      expect(res2.headers['access-control-allow-origin']).toBe('https://origin2.com');
    });
  });
});
