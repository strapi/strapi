import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldDependency, stopAllServers } from '@strapi/tests-shared';

import { request, setupApp, type TestApp } from '../../helpers';

let ctx: TestApp;

describe('Test Graphql Utils', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-utils',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
      },
      seed: {},
    });
  });

  afterAll(stopAllServers);

  test('Load Graphql playground', async () => {
    const res = await request(ctx.server, '/graphql', { headers: { accept: 'text/html' } });

    expect(res.status).toBe(200);
    expect(res.body).toContain('<title>Apollo Server</title>');
  });
});
