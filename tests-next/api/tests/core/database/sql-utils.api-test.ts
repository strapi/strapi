import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

let ctx: TestApp;

const isSQLQuery = (args: Record<string, unknown>) =>
  runInServer<boolean>(ctx.server, 'sql-utils', 'isSQLQuery', args);

describe('sql utils', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'db-sql-utils',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/sql-utils.js'));
      },
    });
  });

  afterAll(stopAllServers);

  describe('isSQLQuery', () => {
    test('query builder: true', async () => {
      const res = await isSQLQuery({ kind: 'query' });
      expect(res).toBe(true);
    });

    test('sql template: true', async () => {
      const res = await isSQLQuery({ kind: 'raw' });
      expect(res).toBe(true);
    });

    test.each([[''], [{}], [[]], [2], [new Date()]])('%s: false', async (value) => {
      const res = await isSQLQuery({ kind: 'value', value, isDate: value instanceof Date });
      expect(res).toBe(false);
    });
  });
});
