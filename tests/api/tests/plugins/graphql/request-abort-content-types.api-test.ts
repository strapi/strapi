import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldContentType,
  scaffoldDependency,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../helpers';

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const LABEL_UID: UID.ContentType = 'api::label.label';

describe('GraphQL request disconnects on generated content types', () => {
  let ctx: TestApp;
  let token: string;

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'request-abort-content-types', action, args);

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-request-abort-content-types',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'article',
          pluralName: 'articles',
          displayName: 'Article',
          attributes: {
            title: { type: 'text' },
            labels: {
              type: 'relation',
              relation: 'manyToMany',
              target: LABEL_UID,
              mappedBy: 'articles',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'label',
          pluralName: 'labels',
          displayName: 'Label',
          attributes: {
            name: { type: 'text' },
            articles: {
              type: 'relation',
              relation: 'manyToMany',
              target: ARTICLE_UID,
              inversedBy: 'labels',
            },
          },
        });
        scaffoldServerScript(app, path.join(__dirname, 'server/request-abort-content-types.js'));
      },
      seed: {
        entries: [
          { uid: ARTICLE_UID, data: { title: 'article' }, ref: 'article' },
          ...Array.from({ length: 5 }, (_, i) => ({
            uid: LABEL_UID,
            data: { name: `label ${i}`, articles: [{ $ref: 'article' }] },
          })),
        ],
        apiTokens: [{ name: 'full', type: 'full-access' }],
      },
    });
    token = ctx.seeded.apiTokens[0].accessKey;
  });

  afterAll(stopAllServers);

  beforeEach(async () => {
    await run('reset');
  });

  const runDisconnectedQuery = async (
    afterRootResolved: () => Promise<unknown> = async () => {}
  ) => {
    const controller = new AbortController();
    fetch(`${ctx.server.url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        query: '{ labels { documentId name articles { documentId title } } }',
      }),
      signal: controller.signal,
    }).catch(() => {});

    await run('waitFor', { name: 'rootResolved' });
    await afterRootResolved();
    controller.abort();
    expect(await run('waitFor', { name: 'disconnected' })).toBe(false);
    await run('release', { name: 'releaseRoot' });
    await run('waitFor', { name: 'operationSettled' });
  };

  test('does not load relations of a generated content type after a client disconnect', async () => {
    await run('spyValidateQuery');

    try {
      // The root resolver validates its own query first, so only count calls after it is done.
      await runDisconnectedQuery(() => run('clearValidateQueryCalls'));

      // The association resolver of Label.articles validates its query before it loads anything.
      expect(await run('validateQueryCalls')).toEqual([]);
    } finally {
      await run('release', { name: 'releaseRoot' });
      await run('restoreValidateQuery');
    }
  });

  test('does not write server errors to the log for skipped fields', async () => {
    await run('spyLogError');

    try {
      await runDisconnectedQuery();

      expect(await run('logErrorCalls')).toEqual([]);
    } finally {
      await run('release', { name: 'releaseRoot' });
      await run('restoreLogError');
    }
  });
});
