import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../../helpers';

// The OpenAPI generator is what this file tests: it calls `generate()` in the server.

type OpenAPIDocument = {
  paths?: Record<string, Record<string, { parameters?: Array<{ name?: string; in?: string }> }>>;
};

/** Returns true if any path operation in the spec has a query parameter with the given name. */
function hasQueryParamInSpec(document: OpenAPIDocument, paramName: string): boolean {
  const paths = document.paths ?? {};
  for (const pathItem of Object.values(paths)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
      const op = pathItem[method];
      if (op?.parameters?.some((p) => p?.name === paramName && p?.in === 'query')) {
        return true;
      }
    }
  }
  return false;
}

let ctx: TestApp;

const generate = (type: 'content-api' | 'admin') =>
  runInServer<OpenAPIDocument>(ctx.server, 'openapi-extra-params', 'generate', { type });

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-openapi-extra-params',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/openapi-extra-params.js'));
    },
  });
});

afterAll(stopAllServers);

/**
 * API test: when contentAPI.addQueryParams is called (e.g. at runtime or in register()),
 * the params are merged into existing content-api routes. The OpenAPI generator reads
 * route.request from strapi.apis/plugins, so the generated spec should include the params.
 */
describe('OpenAPI – extra params from contentAPI.addQueryParams', () => {
  it('includes in the generated spec a query param added via addQueryParams', async () => {
    const document = await generate('content-api');

    expect(document.paths).toBeDefined();
    expect(Object.keys(document.paths ?? {}).length).toBeGreaterThan(0);
    expect(hasQueryParamInSpec(document, 'search')).toBe(true);
  });

  it('does not add a content API query param to the admin spec', async () => {
    const document = await generate('admin');

    expect(Object.keys(document.paths ?? {}).length).toBeGreaterThan(0);
    expect(hasQueryParamInSpec(document, 'search')).toBe(false);
  });
});
