import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldGraphQL, stopAllServers, type App } from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

type CorsConfig = { origin: string | string[]; credentials?: boolean };

const CORS_MIDDLEWARE = "'strapi::cors'";

let ctx: TestApp;

const configureCorsMiddleware = (app: App, corsConfig: CorsConfig) => {
  const file = path.join(app.dir, 'config', 'middlewares.js');
  const source = fs.readFileSync(file, 'utf8');
  if (!source.includes(CORS_MIDDLEWARE)) {
    throw new Error(`No ${CORS_MIDDLEWARE} in ${file}.`);
  }
  fs.writeFileSync(
    file,
    source.replace(CORS_MIDDLEWARE, JSON.stringify({ name: 'strapi::cors', config: corsConfig }))
  );
};

const createStrapiInstanceWithCorsConfig = async (name: string, corsConfig?: CorsConfig) => {
  ctx = await setupApp({
    name,
    scaffold(app) {
      scaffoldGraphQL(app);
      if (corsConfig !== undefined) {
        configureCorsMiddleware(app, corsConfig);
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

describe('Test GraphQL CORS via strapi::cors middleware', () => {
  describe('CORS enabled by default', () => {
    beforeAll(async () => {
      await createStrapiInstanceWithCorsConfig('graphql-cors-default');
    });

    afterAll(stopAllServers);

    test('CORS headers are present with default strapi::cors config', async () => {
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

    test('CORS rejects disallowed origin', async () => {
      const res = await preflight('https://disallowed-origin.com');

      expect(res.headers['access-control-allow-origin']).toBeUndefined();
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

      // Test disallowed origin
      const res3 = await preflight('https://origin3.com');
      expect(res3.headers['access-control-allow-origin']).toBeUndefined();
    });
  });
});
