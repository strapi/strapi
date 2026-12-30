import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { WebSocket, type RawData } from 'ws';
import {
  queryDb,
  runInServer,
  scaffoldConfig,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const RESPONSE_TIMEOUT_MS = 5_000;

type TransferResponse = {
  uuid?: string;
  data?: unknown;
  error?: { message?: string } | null;
};

const waitForResponse = (
  ws: WebSocket,
  uuid: string,
  description: string
): Promise<TransferResponse> =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${description} transfer response ${uuid}`));
    }, RESPONSE_TIMEOUT_MS);

    const onMessage = (raw: RawData) => {
      const response = JSON.parse(raw.toString()) as TransferResponse;

      if (response.uuid !== uuid) {
        ws.once('message', onMessage);
        return;
      }

      clearTimeout(timeout);
      if (response.error) {
        reject(new Error(response.error.message ?? 'Transfer rejected'));
        return;
      }

      resolve(response);
    };

    ws.once('message', onMessage);
  });

const dispatch = async (ws: WebSocket, message: Record<string, unknown>) => {
  const uuid = randomUUID();
  const response = waitForResponse(
    ws,
    uuid,
    `${String(message.type)}:${String(message.command ?? message.action)}`
  );

  ws.send(JSON.stringify({ ...message, uuid }));

  return response;
};

const closeSocket = async (ws: WebSocket) => {
  if (ws.readyState === WebSocket.CLOSED) {
    return;
  }

  await new Promise<void>((resolve) => {
    const timeout = setTimeout(resolve, RESPONSE_TIMEOUT_MS);
    ws.once('close', () => {
      clearTimeout(timeout);
      resolve();
    });
    ws.close();
  });
};

describe('Data transfer push security (api)', () => {
  let ctx: TestApp;
  let rq: Client;

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'data-transfer-push-security', action, args);

  const createPushToken = async (
    name: string,
    description: string,
    permissions: Array<'push' | 'pull'> = ['push']
  ) => {
    const res = await rq.post('/admin/transfer/tokens', {
      body: { name, description, permissions, lifespan: null },
    });
    expect(res.status).toBe(201);
    return res.body.data as { id: Data.ID; accessKey: string };
  };

  const pushUrl = () => `${ctx.server.url.replace(/^http/, 'ws')}/admin/transfer/runner/push`;
  const pullUrl = () => `${ctx.server.url.replace(/^http/, 'ws')}/admin/transfer/runner/pull`;

  const openSocket = async (url: string, accessKey: string) => {
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${accessKey}` } });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out opening transfer socket')),
        RESPONSE_TIMEOUT_MS
      );
      ws.once('open', () => {
        clearTimeout(timeout);
        resolve();
      });
      ws.once('error', reject);
    });
    return ws;
  };

  const createFolderOutsideTransfer = (suffix: string) =>
    run<{ calls: number; createdAt: string | null }>('folderCreateOutsideTransfer', {
      data: { name: `outside-${suffix}`, path: `/outside-${suffix}` },
    });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'data-transfer-push-security',
      scaffold(app) {
        // The app has no admin build: the admin panel route would answer the push request too
        scaffoldConfig(app, 'admin', { serveAdminPanel: false });
        scaffoldServerScript(app, path.join(__dirname, 'server/data-transfer-push-security.js'));
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  test('rejects a protected admin entity streamed by a push-authorized WebSocket client', async () => {
    const suffix = randomUUID();
    const token = await createPushToken(`push-entity-${suffix}`, 'Push security token');
    let ws: WebSocket | undefined;

    try {
      const protectedRole = await queryDb<{ id: Data.ID }>(ctx.server, 'admin::role', 'create', {
        data: { name: `Protected ${suffix}`, code: `protected-${suffix}`, description: '' },
      });
      ws = new WebSocket(pushUrl(), {
        headers: { Authorization: `Bearer ${token.accessKey}` },
      });
      const socket = ws;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('Timed out opening transfer socket')),
          RESPONSE_TIMEOUT_MS
        );
        socket.once('open', () => {
          clearTimeout(timeout);
          resolve();
        });
        socket.once('error', reject);
      });

      const init = await dispatch(socket, {
        type: 'command',
        command: 'init',
        params: {
          transfer: 'push',
          options: {
            strategy: 'restore',
            restore: {
              assets: false,
              configuration: { coreStore: false, webhook: false },
              entities: { include: ['admin::role'] },
            },
          },
        },
      });
      const transferID = (init.data as { transferID: string }).transferID;
      await dispatch(socket, {
        type: 'transfer',
        transferID,
        kind: 'action',
        action: 'bootstrap',
      });
      await dispatch(socket, {
        type: 'transfer',
        transferID,
        kind: 'action',
        action: 'beforeTransfer',
      });

      await dispatch(socket, {
        type: 'transfer',
        transferID,
        kind: 'step',
        action: 'start',
        step: 'entities',
      });

      const ordinaryEntityPath = `/push-folder-${suffix}`;
      await dispatch(socket, {
        type: 'transfer',
        transferID,
        kind: 'step',
        action: 'stream',
        step: 'entities',
        data: [
          {
            type: 'plugin::upload.folder',
            id: 1197,
            data: {
              name: `push-folder-${suffix}`,
              path: ordinaryEntityPath,
            },
          },
        ],
      });

      await expect(
        dispatch(socket, {
          type: 'transfer',
          transferID,
          kind: 'step',
          action: 'stream',
          step: 'entities',
          data: [
            {
              type: 'admin::user',
              id: 1198,
              data: {
                email: `push-user-${suffix}@example.test`,
                firstname: 'Push',
                lastname: 'User',
              },
            },
          ],
        })
      ).rejects.toThrow(/admin/i);

      await expect(
        queryDb(ctx.server, 'admin::role', 'findOne', { where: { id: protectedRole.id } })
      ).resolves.toMatchObject({
        id: protectedRole.id,
      });

      await expect(
        queryDb(ctx.server, 'plugin::upload.folder', 'findOne', {
          where: { path: ordinaryEntityPath },
        })
      ).resolves.toBeNull();

      const lifecycleCalls = await run<number>('folderCreateLifecycleCalls', {
        data: { name: `local-${suffix}`, path: `/local-${suffix}` },
      });
      expect(lifecycleCalls).toBeGreaterThan(0);

      await expect(
        dispatch(socket, {
          type: 'command',
          command: 'end',
          params: { transferID },
        })
      ).rejects.toThrow(/terminated/i);
    } finally {
      if (ws) {
        await closeSocket(ws);
      }
    }
  });

  test('rejects a protected endpoint in a streamed link before mapping', async () => {
    const suffix = randomUUID();
    const token = await createPushToken(`push-link-${suffix}`, 'Push security link token');
    const ws = new WebSocket(pushUrl(), {
      headers: { Authorization: `Bearer ${token.accessKey}` },
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('Timed out opening transfer socket')),
          RESPONSE_TIMEOUT_MS
        );
        ws.once('open', () => {
          clearTimeout(timeout);
          resolve();
        });
        ws.once('error', reject);
      });
      const init = await dispatch(ws, {
        type: 'command',
        command: 'init',
        params: {
          transfer: 'push',
          options: {
            strategy: 'restore',
            restore: {
              assets: false,
              configuration: { coreStore: false, webhook: false },
              entities: { include: [] },
            },
          },
        },
      });
      const transferID = (init.data as { transferID: string }).transferID;
      await dispatch(ws, {
        type: 'transfer',
        transferID,
        kind: 'action',
        action: 'bootstrap',
      });
      await dispatch(ws, {
        type: 'transfer',
        transferID,
        kind: 'action',
        action: 'beforeTransfer',
      });
      await dispatch(ws, {
        type: 'transfer',
        transferID,
        kind: 'step',
        action: 'start',
        step: 'entities',
      });
      await dispatch(ws, {
        type: 'transfer',
        transferID,
        kind: 'step',
        action: 'end',
        step: 'entities',
      });
      await dispatch(ws, {
        type: 'transfer',
        transferID,
        kind: 'step',
        action: 'start',
        step: 'links',
      });

      await expect(
        dispatch(ws, {
          type: 'transfer',
          transferID,
          kind: 'step',
          action: 'stream',
          step: 'links',
          data: [
            {
              kind: 'relation.basic',
              relation: 'oneToOne',
              left: { type: 'plugin::upload.folder', ref: 1197, field: 'parent' },
              right: { type: 'admin::role', ref: 1 },
            },
          ],
        })
      ).rejects.toThrow(/admin/i);
    } finally {
      await closeSocket(ws);
    }
  });

  test('rejects a raw protected owner join-column before writing an allowed entity', async () => {
    const suffix = randomUUID();
    const role = await queryDb<{ id: Data.ID }>(ctx.server, 'admin::role', 'create', {
      data: { name: `Owner ${suffix}`, code: `owner-${suffix}`, description: '' },
    });
    const creator = await queryDb<{ id: Data.ID }>(ctx.server, 'admin::user', 'create', {
      data: {
        email: `owner-${suffix}@example.test`,
        firstname: 'Owner',
        lastname: 'User',
        password: 'password',
        roles: [role.id],
        isActive: true,
      },
    });
    const token = await createPushToken(`push-owner-${suffix}`, 'Push security owner token');
    const createdBy = await run<{ target?: string; joinColumn?: { name?: string } } | null>(
      'folderAttribute',
      { name: 'createdBy' }
    );
    const createdByColumn = createdBy?.joinColumn?.name;
    expect(createdBy?.target).toBe('admin::user');
    expect(createdByColumn).toEqual(expect.any(String));

    const ws = new WebSocket(pushUrl(), {
      headers: { Authorization: `Bearer ${token.accessKey}` },
    });
    const folderPath = `/push-owner-${suffix}`;

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('Timed out opening transfer socket')),
          RESPONSE_TIMEOUT_MS
        );
        ws.once('open', () => {
          clearTimeout(timeout);
          resolve();
        });
        ws.once('error', reject);
      });
      const init = await dispatch(ws, {
        type: 'command',
        command: 'init',
        params: {
          transfer: 'push',
          options: {
            strategy: 'restore',
            restore: {
              assets: false,
              configuration: { coreStore: false, webhook: false },
              entities: { include: [] },
            },
          },
        },
      });
      const transferID = (init.data as { transferID: string }).transferID;
      for (const action of ['bootstrap', 'beforeTransfer'] as const) {
        await dispatch(ws, { type: 'transfer', transferID, kind: 'action', action });
      }
      await dispatch(ws, {
        type: 'transfer',
        transferID,
        kind: 'step',
        action: 'start',
        step: 'entities',
      });

      await expect(
        dispatch(ws, {
          type: 'transfer',
          transferID,
          kind: 'step',
          action: 'stream',
          step: 'entities',
          data: [
            {
              type: 'plugin::upload.folder',
              id: 1199,
              data: {
                name: `push-owner-${suffix}`,
                path: folderPath,
                [createdByColumn as string]: creator.id,
              },
            },
          ],
        })
      ).rejects.toThrow(/admin::user/i);

      await expect(
        queryDb(ctx.server, 'plugin::upload.folder', 'findOne', { where: { path: folderPath } })
      ).resolves.toBeNull();
      await expect(
        queryDb(ctx.server, 'admin::user', 'findOne', { where: { id: creator.id } })
      ).resolves.toMatchObject({ id: creator.id });
    } finally {
      await closeSocket(ws);
    }
  });

  test('keeps lifecycles on for writes outside an open pull', async () => {
    const suffix = randomUUID();
    const token = await createPushToken(`pull-lifecycles-${suffix}`, 'Pull lifecycles', ['pull']);
    const ws = await openSocket(pullUrl(), token.accessKey);

    try {
      const init = await dispatch(ws, {
        type: 'command',
        command: 'init',
        params: { transfer: 'pull' },
      });
      const transferID = (init.data as { transferID: string }).transferID;
      await dispatch(ws, { type: 'transfer', transferID, kind: 'action', action: 'bootstrap' });

      const outside = await createFolderOutsideTransfer(suffix);
      expect(outside.calls).toBeGreaterThan(0);
      expect(outside.createdAt).not.toBeNull();
    } finally {
      await closeSocket(ws);
    }
  });

  test('keeps lifecycles on for writes outside an open push', async () => {
    const suffix = randomUUID();
    const token = await createPushToken(`push-lifecycles-${suffix}`, 'Push lifecycles');
    const ws = await openSocket(pushUrl(), token.accessKey);

    try {
      await dispatch(ws, {
        type: 'command',
        command: 'init',
        params: {
          transfer: 'push',
          options: {
            strategy: 'restore',
            restore: {
              assets: false,
              configuration: { coreStore: false, webhook: false },
              entities: { include: [] },
            },
          },
        },
      });

      const outside = await createFolderOutsideTransfer(suffix);
      expect(outside.calls).toBeGreaterThan(0);
      expect(outside.createdAt).not.toBeNull();
    } finally {
      await closeSocket(ws);
    }
  });
});
