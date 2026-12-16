// The Document Service middlewares are what this file tests: they run in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documents, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import type { Fixture } from '../utils/fixtures';
import resources from './resources/middlewares';
import { ARTICLE_UID, setupDocumentServiceApp, type DocumentServiceApp } from './utils';

let ctx: DocumentServiceApp;

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-middlewares',
    resources,
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/middlewares.js'));
    },
  });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  describe('Middlewares', () => {
    it('Add filters', async () => {
      // A middleware that sets the filters of findMany (server/middlewares.js)
      await runInServer(ctx.server, 'middlewares', 'addFilters');

      const articles = await documents<Fixture[]>(ctx.server, ARTICLE_UID, 'findMany');

      expect(articles).toHaveLength(1);
    });
  });
});
