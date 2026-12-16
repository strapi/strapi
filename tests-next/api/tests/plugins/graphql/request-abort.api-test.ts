import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldDependency,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { request, setupApp, type TestApp } from '../../helpers';

interface Counters {
  nestedFieldCalls: number;
  laterMutationCalls: number;
}

describe('GraphQL request disconnects', () => {
  let ctx: TestApp;
  let token: string;

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'request-abort', action, args);

  const requestGraphQL = async (query: string) => {
    const res = await request(ctx.server, '/graphql', { method: 'POST', token, body: { query } });
    return { statusCode: res.status, body: res.body };
  };

  const startRequest = (query: string) => {
    const controller = new AbortController();
    fetch(`${ctx.server.url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ query }),
      signal: controller.signal,
    }).catch(() => {});
    return controller;
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-request-abort',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldServerScript(app, path.join(__dirname, 'server/request-abort.js'));
      },
      seed: { apiTokens: [{ name: 'full', type: 'full-access' }] },
    });
    token = ctx.seeded.apiTokens[0].accessKey;
  });

  afterAll(stopAllServers);

  beforeEach(async () => {
    await run('reset');
  });

  test('stops future query fields after a client disconnect without affecting live requests', async () => {
    try {
      const disconnectedQuery = startRequest('{ slow { value } }');

      await run('waitFor', { name: 'queryStarted' });
      disconnectedQuery.abort();
      expect(await run('waitFor', { name: 'queryDisconnected' })).toBe(false);

      const liveResponse = await requestGraphQL('{ live { value } }');
      expect(liveResponse).toEqual({
        statusCode: 200,
        body: { data: { live: { value: 'completed' } } },
      });

      await run('release', { name: 'releaseQuery' });
      await run('waitFor', { name: 'operationSettled' });
      expect((await run<Counters>('counters')).nestedFieldCalls).toBe(1);
    } finally {
      await run('release', { name: 'releaseQuery' });
    }
  });

  test('stops later serial mutation fields after a client disconnect', async () => {
    try {
      const disconnectedMutation = startRequest('mutation { slowMutation laterMutation }');

      await run('waitFor', { name: 'mutationStarted' });
      disconnectedMutation.abort();
      expect(await run('waitFor', { name: 'mutationDisconnected' })).toBe(false);

      await run('release', { name: 'releaseMutation' });
      await run('waitFor', { name: 'operationSettled' });
      expect((await run<Counters>('counters')).laterMutationCalls).toBe(0);
    } finally {
      await run('release', { name: 'releaseMutation' });
    }
  });
});
