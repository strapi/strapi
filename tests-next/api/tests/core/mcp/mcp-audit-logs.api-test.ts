import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldConfig,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';
import { createMcpClient, type AdminPermission, type AdminToken } from './utils/mcp-client';

/**
 * Empirical test: are actions performed through the MCP server recorded in audit-logs?
 *
 * This boots a real Strapi (EE, with MCP enabled), performs a document `create`
 * through the MCP server, and checks whether an `entry.create` audit-log row is
 * written. It contrasts it with the same create through the admin content-manager
 * API, which IS audited today — isolating the MCP path as the difference.
 *
 * Audit-logs require the EE license, so the suite is skipped in CE.
 */

const MODEL_UID: UID.ContentType = 'api::mcp-audit-doc.mcp-audit-doc';
const SLUG = 'mcp-audit-doc';

const CM_ACTIONS = {
  read: 'plugin::content-manager.explorer.read',
  create: 'plugin::content-manager.explorer.create',
  delete: 'plugin::content-manager.explorer.delete',
} as const;

// Requests are issued by a dedicated admin (not the default super admin) so that asserting the
// audited actor is the token owner is discriminating.
const tokenOwner = {
  email: 'mcp-audit-owner@test.com',
  firstname: 'Mcp',
  lastname: 'Owner',
  password: 'Password123',
  roles: ['strapi-super-admin'],
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'mcp-audit-logs',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'mcp-audit-doc',
        pluralName: 'mcp-audit-docs',
        displayName: 'mcp-audit-doc',
        attributes: { title: { type: 'string' } },
      });
      scaffoldConfig(app, 'features', { future: { adminTokens: true } });
      scaffoldConfig(app, 'server', { mcp: { enabled: true } });
      scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
      scaffoldServerScript(app, path.join(__dirname, 'server/mcp-audit-logs.js'));
    },
    seed: { adminUsers: [SUPER_ADMIN, tokenOwner] },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'audit-logs',
  () => ctx?.server,
  'MCP actions in audit-logs (api)',
  () => {
    let rq: Client;
    let tokenOwnerId: number;
    let mcp: ReturnType<typeof createMcpClient>;
    let tokenCount = 0;

    const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
      runInServer<T>(ctx.server, 'mcp-audit-logs', action, args);

    const deleteAllAdminTokens = async () => {
      await queryDb(ctx.server, 'admin::api-token', 'deleteMany', { where: { kind: 'admin' } });
    };

    const deleteAllDocuments = async () => {
      await queryDb(ctx.server, MODEL_UID, 'deleteMany', {});
    };

    const deleteAllAuditLogs = async () => {
      await queryDb(ctx.server, 'admin::audit-log', 'deleteMany');
    };

    // Scope to this suite's own content type.
    const findLogsForModel = async (action?: string) => {
      const logs = await queryDb<Array<{ action: string; payload?: any; user: { id: number } }>>(
        ctx.server,
        'admin::audit-log',
        'findMany',
        {
          ...(action ? { where: { action } } : {}),
          populate: ['user'],
        }
      );
      return logs.filter((log) => log.payload?.uid === MODEL_UID);
    };

    beforeAll(async () => {
      // A second admin (super-admin role) owns the tokens, so the actor assertion distinguishes the
      // token owner from the default super admin.
      tokenOwnerId = ctx.seeded.adminUsers.find((user) => user.email === tokenOwner.email)!.id;
      rq = await createAdminClient(ctx.server, tokenOwner);
      mcp = createMcpClient(ctx.server, 'strapi-mcp-audit-test');
    });

    afterEach(async () => {
      await deleteAllDocuments();
      await deleteAllAdminTokens();
      // Deferred audit writes may still be in flight; drain then clear so a
      // pending row can't leak into the next test.
      await quiesceAuditLogs();
    });

    const createAdminToken = async (adminPermissions: AdminPermission[]): Promise<AdminToken> => {
      tokenCount += 1;
      const res = await rq.post('/admin/admin-tokens', {
        body: { name: `mcp-audit-token-${tokenCount}`, adminPermissions },
      });
      expect(res.status).toBe(201);
      return res.body.data;
    };

    const fieldPermission = (action: string, fields: string[]): AdminPermission => ({
      action,
      subject: MODEL_UID,
      conditions: [],
      properties: { fields },
    });

    // The delete action carries no `fields` (passing one is rejected with a 400).
    const actionPermission = (action: string): AdminPermission => ({
      action,
      subject: MODEL_UID,
      conditions: [],
      properties: {},
    });

    const sleep = (ms: number) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      });

    // entry.* events fire on a microtask after commit, so poll rather than sleep.
    const waitForAuditLog = async (action: string, timeout = 2000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const [log] = await findLogsForModel(action);
        if (log) return log;
        await sleep(50);
      }
      throw new Error(`Expected a ${action} audit log within ${timeout}ms`);
    };

    // Assert exactly one row landed, catching a late duplicate from a second
    // subscription/emission that arrives after the first row appears.
    const expectExactlyOneLog = async (action: string) => {
      await waitForAuditLog(action);
      await sleep(200);
      const logs = await findLogsForModel(action);
      expect(logs).toHaveLength(1);
      return logs[0];
    };

    // Delete audit rows, then drain any deferred write still in flight so it
    // can't leak into the next test.
    const quiesceAuditLogs = async (timeout = 2000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        await deleteAllAuditLogs();
        await sleep(150);
        const [leaked] = await findLogsForModel();
        if (!leaked) return;
      }
      throw new Error('Audit logs did not quiesce; a deferred write kept landing');
    };

    // ---------------------------------------------------------------------------
    // Tests
    // ---------------------------------------------------------------------------

    test('sanity: a create through the admin content-manager IS audited', async () => {
      const { status } = await rq.post(`/content-manager/collection-types/${MODEL_UID}`, {
        body: { title: 'created via admin' },
      });
      expect(status).toBe(201);

      const log = await expectExactlyOneLog('entry.create');
      expect(log.payload).toMatchObject({ origin: 'admin-panel' });
    });

    test('a create through MCP is audited and tagged with the mcp origin', async () => {
      const token = await createAdminToken([
        fieldPermission(CM_ACTIONS.create, ['title']),
        fieldPermission(CM_ACTIONS.read, ['title']),
      ]);
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, `create_${SLUG}`, {
        data: { title: 'created via mcp' },
      });

      expect(response.error).toBeUndefined();
      expect(response.result?.isError).not.toBe(true);
      const stored = await documents<Array<{ title: string }>>(
        ctx.server,
        MODEL_UID,
        'findMany',
        {}
      );
      expect(stored).toHaveLength(1);
      expect(stored[0].title).toBe('created via mcp');

      const log = await expectExactlyOneLog('entry.create');
      expect(log.payload).toMatchObject({ origin: 'mcp' });
      // The audited actor is the admin token's owner.
      expect(log.user.id).toBe(tokenOwnerId);
    });

    test('a read through MCP is NOT audited', async () => {
      // Seed before watching below, so its create event can't match the signal. It goes through
      // the test plugin's content API route, which audit logs skip like a call with no request.
      await documents(ctx.server, MODEL_UID, 'create', { data: { title: 'seed for read' } });

      const token = await createAdminToken([
        fieldPermission(CM_ACTIONS.read, ['title']),
        fieldPermission(CM_ACTIONS.create, ['title']),
      ]);
      await mcp.initializeSession(token.accessKey);

      // A subscriber registered now runs after the audit-logs subscriber in the emit loop, so when
      // it sees the sentinel's entry.create the audit row is already committed — an explicit
      // completion signal, not a timed guess (server/mcp-audit-logs.js). Assumes the audit
      // subscriber isn't re-registered mid-test (ee.enable/update re-push it to the end); EE is on
      // at boot here, so that never happens.
      await run('watchEntryCreate', { uid: MODEL_UID });

      try {
        const read = await mcp.callTool(token.accessKey, `list_${SLUG}`, {});
        expect(read.error).toBeUndefined();
        expect(read.result?.isError).not.toBe(true);
        // Guard against an empty/failed read silently passing: it must return rows.
        const readResults = read.result?.structuredContent?.results as unknown[] | undefined;
        expect(Array.isArray(readResults)).toBe(true);
        expect(readResults?.length).toBeGreaterThan(0);

        // The read emits no entry.* event. Fire a sentinel create and wait for the
        // subscriber signal confirming its audit row was written.
        const create = await mcp.callTool(token.accessKey, `create_${SLUG}`, {
          data: { title: 'after read' },
        });
        expect(create.result?.isError).not.toBe(true);
        await vi.waitFor(
          async () => {
            expect(await run<number>('entryCreatesSeen')).toBeGreaterThan(0);
          },
          { timeout: 5000, interval: 50 }
        );
      } finally {
        await run('stopWatching');
      }

      // The sentinel's row is the only one: the read produced nothing.
      const logs = await findLogsForModel();
      expect(logs).toHaveLength(1);
      expect(logs[0].action).toBe('entry.create');
    });

    test('a delete through MCP is audited and tagged with the mcp origin', async () => {
      const seeded = await documents<{ documentId: string }>(ctx.server, MODEL_UID, 'create', {
        data: { title: 'to be deleted via mcp' },
      });

      const token = await createAdminToken([
        actionPermission(CM_ACTIONS.delete),
        fieldPermission(CM_ACTIONS.read, ['title']),
      ]);
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, `delete_${SLUG}`, {
        documentId: seeded.documentId,
      });
      expect(response.error).toBeUndefined();
      expect(response.result?.isError).not.toBe(true);

      const log = await expectExactlyOneLog('entry.delete');
      expect(log.payload).toMatchObject({ origin: 'mcp' });
      expect(log.user.id).toBe(tokenOwnerId);
    });
  }
);
