import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import {
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  seed,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  toQueryString,
  type Client,
  type TestApp,
} from '../../../../helpers';
import { createRq, deleteAuditLogs, findAuditLogs, type Rq } from './utils/audit-logs';

const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'articles',
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  description: '',
  draftAndPublish: true,
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    title: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    password: {
      type: 'password',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
  },
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'audit-logs',
    scaffold(app) {
      scaffoldContentType(app, articleModel);
      scaffoldServerScript(app, path.join(__dirname, 'server/audit-logs.js'));
    },
    seed: { adminUsers: [SUPER_ADMIN], apiTokens: [{ name: 'content-api', type: 'full-access' }] },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'audit-logs',
  () => ctx?.server,
  'Audit logs',
  () => {
    let rq: Rq;
    let exportRq: Rq;
    let contentApiRq: Rq;

    /** `rq` keeping the byte order mark the CSV export starts with: `Response.text()` drops it. */
    const createExportRq =
      (client: Client): Rq =>
      async ({ url, qs = {} }) => {
        const search = toQueryString(qs);
        const res = await fetch(`${client.server.url}${url}${search ? `?${search}` : ''}`, {
          headers: { authorization: `Bearer ${client.token}` },
        });
        const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
        const headers: Record<string, string> = {};
        res.headers.forEach((value, name) => {
          headers[name] = value;
        });
        return { statusCode: res.status, body: text, text, headers };
      };

    const createArticle = async (data: Record<string, unknown>) => {
      const { statusCode, body } = await rq({
        method: 'POST',
        url: '/content-manager/collection-types/api::article.article',
        body: data,
      });
      expect(statusCode).toBe(201);

      return body;
    };

    beforeAll(async () => {
      const admin = await createAdminClient(ctx.server, SUPER_ADMIN);
      rq = createRq(admin);
      exportRq = createExportRq(admin);
      contentApiRq = createRq(
        createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey })
      );

      // The login is recorded after its response.
      await vi.waitFor(
        async () => {
          expect(await findAuditLogs(ctx.server, { action: 'admin.auth.success' })).toHaveLength(1);
        },
        { timeout: 5_000 }
      );

      // Ensure the audit logs are empty
      await deleteAuditLogs(ctx.server);

      await Promise.all([
        createArticle({ title: 'Article1', password: 'password' }),
        createArticle({ title: 'Article2', password: 'password' }),
        createArticle({ title: 'Article3', password: 'password' }),
      ]);

      // Entry events are recorded after the response too.
      await vi.waitFor(
        async () => {
          expect(await findAuditLogs(ctx.server, { action: 'entry.create' })).toHaveLength(3);
        },
        { timeout: 5_000 }
      );
    });

    test('Ignores admin requests that emit no audited event (webhook trigger)', async () => {
      // Created through the store so that only the trigger request is under test.
      const webhook = await runInServer<{ id: Data.ID }>(
        ctx.server,
        'audit-logs',
        'createWebhook',
        {
          name: 'test',
          url: 'https://example.com/hook',
          headers: {},
          events: [],
        }
      );
      // No network: the delivery itself is not what is under test.
      await runInServer(ctx.server, 'audit-logs', 'stubWebhookRunner');

      try {
        const res = await rq({ method: 'POST', url: `/admin/webhooks/${webhook.id}/trigger` });

        const { body } = await rq({ method: 'GET', url: '/admin/audit-logs' });

        expect(res.statusCode).toBe(200);
        expect(await runInServer(ctx.server, 'audit-logs', 'webhookRunnerCalls')).toBe(1);
        expect(body.results.length).toBe(3);
      } finally {
        await runInServer(ctx.server, 'audit-logs', 'restoreWebhookRunner');
      }
    });

    test('Ignores content-api requests', async () => {
      const res = await contentApiRq({
        method: 'POST',
        url: '/articles',
        body: { data: { title: 'Content api article' } },
      });
      expect(res.statusCode).toBe(201);

      // The entry event is emitted after the response.
      await vi.waitFor(
        async () => {
          expect(await runInServer(ctx.server, 'audit-logs', 'createdEntries')).toContain(
            'Content api article'
          );
        },
        { timeout: 5_000 }
      );

      const { body } = await rq({ method: 'GET', url: '/admin/audit-logs' });

      expect(body.results.length).toBe(3);
    });

    test('Ignores events emitted to the eventHub outside the context of the admin api', async () => {
      await runInServer(ctx.server, 'audit-logs', 'emitEvent', {
        name: 'entry.create',
        payload: { meta: 'test' },
      });

      const { body } = await rq({ method: 'GET', url: '/admin/audit-logs' });

      expect(body.results.length).toBe(3);
    });

    test('Finds many audit logs', async () => {
      const { body } = await rq({ method: 'GET', url: '/admin/audit-logs' });

      expect(body.results.length).toBe(3);
      expect(body.results[0]).toMatchObject({
        id: expect.any(Number),
        action: expect.any(String),
        date: expect.any(String),
        payload: expect.any(Object),
        user: expect.any(Object),
      });
    });

    test('Finds one audit log', async () => {
      const [auditLogToGet] = await findAuditLogs(ctx.server);
      const { body } = await rq({
        method: 'GET',
        url: `/admin/audit-logs/${auditLogToGet.id}`,
      });

      expect(body.id).toBe(auditLogToGet.id);
      expect(body).toMatchObject({
        id: expect.any(Number),
        action: expect.any(String),
        date: expect.any(String),
        payload: expect.any(Object),
        user: expect.any(Object),
      });
    });

    describe('Export', () => {
      const CSV_HEADER = 'id,action,date,user_id,user_email,user_display_name,origin,payload';

      const countAuditLogs = async () => queryDb<number>(ctx.server, 'admin::audit-log', 'count');

      test('Exports every matching audit log as one concatenated CSV, including its own event', async () => {
        const countBefore = await countAuditLogs();

        let res = await exportRq({
          method: 'GET',
          url: '/admin/audit-logs/export',
          qs: { pageSize: 2 },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(res.headers['content-disposition']).toContain('attachment');
        expect(res.headers['access-control-expose-headers']).toContain('X-Audit-Logs-Export-Until');

        expect(res.text.startsWith(`\uFEFF${CSV_HEADER}`)).toBe(true);

        const until = res.headers['x-audit-logs-export-until'];
        const token = res.headers['x-audit-logs-export-token'];
        let cursor = res.headers['x-audit-logs-export-next-cursor'];
        expect(until).toBeDefined();
        expect(cursor).toBeDefined();
        expect(token).toBeDefined();
        expect(res.headers['x-audit-logs-export-part-size']).toBe('2');

        let csv = res.text;
        while (cursor && cursor !== 'none') {
          res = await exportRq({
            method: 'GET',
            url: '/admin/audit-logs/export',
            qs: { pageSize: 2, cursor, until, token },
          });

          expect(res.statusCode).toBe(200);
          expect(res.headers['x-audit-logs-export-until']).toBe(until);
          // Continuations carry rows only, so the concatenation is one file
          expect(res.text.includes(CSV_HEADER)).toBe(false);

          csv += res.text;
          cursor = res.headers['x-audit-logs-export-next-cursor'];
        }

        expect(res.headers['x-audit-logs-export-next-cursor']).toBe('none');

        const rows = csv.trim().split('\r\n').slice(1);
        expect(rows.length).toBe(countBefore + 1);
        expect(csv).toContain('audit-log.export');
        expect(csv).toContain(SUPER_ADMIN.email);

        const ids = rows.map((row) => row.split(',')[0]);
        expect(new Set(ids).size).toBe(ids.length);
      });

      test('Export honours the filters and still returns the full matching set', async () => {
        const res = await rq({
          method: 'GET',
          url: '/admin/audit-logs/export',
          qs: { filters: { action: { $eq: 'entry.create' } }, pageSize: 2 },
        });

        expect(res.statusCode).toBe(200);

        const until = res.headers['x-audit-logs-export-until'];
        const token = res.headers['x-audit-logs-export-token'];
        let cursor = res.headers['x-audit-logs-export-next-cursor'];
        let csv = res.text;

        while (cursor && cursor !== 'none') {
          const partRes = await rq({
            method: 'GET',
            url: '/admin/audit-logs/export',
            qs: { filters: { action: { $eq: 'entry.create' } }, pageSize: 2, cursor, until, token },
          });
          csv += partRes.text;
          cursor = partRes.headers['x-audit-logs-export-next-cursor'];
        }

        const rows = csv.trim().split('\r\n').slice(1);
        expect(rows.length).toBe(3);
        for (const row of rows) {
          expect(row).toContain('entry.create');
        }
      });

      test('Refuses an export exceeding the configured cap', async () => {
        await runInServer(ctx.server, 'audit-logs', 'setExportMaxRows', 1);

        try {
          const res = await rq({ method: 'GET', url: '/admin/audit-logs/export' });

          expect(res.statusCode).toBe(413);
        } finally {
          await runInServer(ctx.server, 'audit-logs', 'resetExportMaxRows');
        }
      });

      test('Refuses a cursored request that lacks a valid continuation token', async () => {
        const countBefore = await countAuditLogs();

        const forged = await rq({
          method: 'GET',
          url: '/admin/audit-logs/export',
          qs: { cursor: 1, until: 999999, token: 'forged' },
        });

        expect(forged.statusCode).toBe(400);

        const missing = await rq({
          method: 'GET',
          url: '/admin/audit-logs/export',
          qs: { cursor: 1 },
        });

        expect(missing.statusCode).toBe(400);

        expect(await countAuditLogs()).toBe(countBefore);
      });

      test('Returns 403 for a user with the read permission but not the export one', async () => {
        await seed(ctx.server, {
          adminRoles: [
            {
              name: 'audit-logs-viewer',
              code: 'audit-logs-viewer',
              description: 'Can read audit logs but not export them',
              permissions: [
                { action: 'admin::audit-logs.read', subject: null, conditions: [], properties: {} },
              ],
            },
          ],
          adminUsers: [
            {
              email: 'audit-viewer@test.com',
              firstname: 'Audit',
              lastname: 'Viewer',
              password: 'Password123',
              roles: ['audit-logs-viewer'],
            },
          ],
        });

        const rqViewer = createRq(
          await createAdminClient(ctx.server, {
            email: 'audit-viewer@test.com',
            password: 'Password123',
          })
        );

        const readRes = await rqViewer({ method: 'GET', url: '/admin/audit-logs' });
        expect(readRes.statusCode).toBe(200);

        const exportRes = await rqViewer({ method: 'GET', url: '/admin/audit-logs/export' });
        expect(exportRes.statusCode).toBe(403);
      });

      test('Returns 403 for a user with the export permission but not the read one', async () => {
        await seed(ctx.server, {
          adminRoles: [
            {
              name: 'audit-logs-exporter-only',
              code: 'audit-logs-exporter-only',
              description: 'Holds the export permission without read',
              permissions: [
                {
                  action: 'admin::audit-logs.export',
                  subject: null,
                  conditions: [],
                  properties: {},
                },
              ],
            },
          ],
          adminUsers: [
            {
              email: 'audit-exporter@test.com',
              firstname: 'Audit',
              lastname: 'Exporter',
              password: 'Password123',
              roles: ['audit-logs-exporter-only'],
            },
          ],
        });

        const rqExporter = createRq(
          await createAdminClient(ctx.server, {
            email: 'audit-exporter@test.com',
            password: 'Password123',
          })
        );

        const exportRes = await rqExporter({ method: 'GET', url: '/admin/audit-logs/export' });
        expect(exportRes.statusCode).toBe(403);
      });
    });
  }
);
