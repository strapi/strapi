import path from 'node:path';

import type { Modules, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createWebhookReceiver,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
  type WebhookReceiver,
} from '../../helpers';

type Webhook = Modules.WebhookStore.Webhook;

// The invalid content type events of the tests can have any shape.
type WebhookInput = Omit<Partial<Webhook>, 'contentTypeEvents'> & { contentTypeEvents?: unknown };

let ctx: TestApp;
let rq: Client;

const ARTICLE_UID: UID.ContentType = 'api::webhook-article.webhook-article';
const PAGE_UID: UID.ContentType = 'api::webhook-page.webhook-page';

const defaultWebhook = {
  name: 'test',
  url: 'https://example.com',
  headers: {},
  events: [],
} satisfies Omit<Webhook, 'id' | 'isEnabled'>;

const createWebhook = async (webhook: WebhookInput) => {
  const res = await rq.post('/admin/webhooks', {
    body: {
      ...defaultWebhook,
      ...webhook,
    },
  });

  return {
    status: res.status,
    webhook: res.body.data,
  };
};

const updateWebhook = async (id: Webhook['id'], webhook: WebhookInput) => {
  const res = await rq.put(`/admin/webhooks/${id}`, {
    body: {
      ...defaultWebhook,
      ...webhook,
    },
  });

  return {
    status: res.status,
    webhook: res.body.data,
  };
};

const deleteWebhook = async (id: Webhook['id']) => {
  const res = await rq.delete(`/admin/webhooks/${id}`);

  return {
    status: res.status,
    webhook: res.body.data,
  };
};

/** Sets NODE_ENV in the server, where the url validation reads it. Returns the previous value. */
const setServerNodeEnv = (value: string | undefined) =>
  runInServer<string | undefined>(ctx.server, 'admin-webhooks', 'setNodeEnv', { value });

describe('Admin API Webhooks', () => {
  // Initialization Actions
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-webhooks',
      scaffold(app) {
        for (const name of ['webhook-article', 'webhook-page']) {
          scaffoldContentType(app, {
            draftAndPublish: false,
            singularName: name,
            pluralName: `${name}s`,
            displayName: name,
            kind: 'collectionType',
            attributes: {
              name: {
                type: 'string',
              },
            },
          });
        }
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-webhooks.js'));
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  // Cleanup actions
  afterAll(stopAllServers);

  test('Can create a webhook', async () => {
    const { webhook, status } = await createWebhook({
      url: 'https://example.com',
    });

    expect(status).toBe(201);
    expect(webhook).toMatchObject({
      id: expect.anything(),
      ...defaultWebhook,
      url: 'https://example.com',
    });
  });

  // No destination check is on by default, in any environment
  test('Can create a webhook with a local or private url on production', async () => {
    const originalNodeEnv = await setServerNodeEnv('production');

    try {
      const { status } = await createWebhook({ url: 'http://localhost:1337' });
      const { status: statusPrivate } = await createWebhook({ url: 'http://10.0.0.5/hook' });

      expect(status).toBe(201);
      expect(statusPrivate).toBe(201);
    } finally {
      await setServerNodeEnv(originalNodeEnv);
    }
  });

  // https://github.com/strapi/strapi/issues/26876
  test('Sends a webhook to a local url on production', async () => {
    const receiver = await createWebhookReceiver();
    const originalNodeEnv = await setServerNodeEnv('production');

    try {
      const { webhook, status } = await createWebhook({ url: `${receiver.url}/hook` });

      expect(status).toBe(201);

      const res = await rq.post(`/admin/webhooks/${webhook.id}/trigger`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ statusCode: 200 });
      expect(receiver.calls).toHaveLength(1);
      expect(receiver.calls[0].headers['x-strapi-event']).toBe('trigger-test');
    } finally {
      await setServerNodeEnv(originalNodeEnv);
      await receiver.close();
    }
  });

  test('Can not create a webhook with a url that has no valid host', async () => {
    const { status } = await createWebhook({ url: '私の.家' });

    expect(status).toBe(400);
  });

  test('Can not create a webhook with an invalid url', async () => {
    const { status } = await createWebhook({
      url: 'invalid-url',
    });

    expect(status).toBe(400);
  });

  test('Can update a webhook', async () => {
    const { webhook: createdWebhook } = await createWebhook({
      url: 'https://example.com',
    });

    const { webhook, status } = await updateWebhook(createdWebhook.id, {
      url: 'https://example.com/updated',
    });

    expect(status).toBe(200);
    expect(webhook).toMatchObject({
      id: createdWebhook.id,
      ...defaultWebhook,
      url: 'https://example.com/updated',
    });
  });

  test('Can delete a webhook', async () => {
    const { webhook: createdWebhook } = await createWebhook({
      url: 'https://example.com',
    });

    const { webhook, status } = await deleteWebhook(createdWebhook.id);

    expect(status).toBe(200);
    expect(webhook).toMatchObject({
      id: createdWebhook.id,
      ...defaultWebhook,
      url: 'https://example.com',
    });
  });

  describe('Content type events', () => {
    test('A webhook has no content type events by default', async () => {
      const { webhook, status } = await createWebhook({});

      expect(status).toBe(201);
      expect(webhook.contentTypeEvents).toEqual({});
    });

    test('Can select events per content type', async () => {
      const { webhook: createdWebhook, status } = await createWebhook({
        contentTypeEvents: { [ARTICLE_UID]: ['entry.create'] },
      });

      expect(status).toBe(201);
      expect(createdWebhook.contentTypeEvents).toEqual({ [ARTICLE_UID]: ['entry.create'] });

      const contentTypeEvents = {
        [ARTICLE_UID]: ['entry.create', 'entry.update'],
        [PAGE_UID]: ['entry.delete'],
      };
      const { webhook, status: updateStatus } = await updateWebhook(createdWebhook.id, {
        contentTypeEvents,
      });

      expect(updateStatus).toBe(200);
      expect(webhook.contentTypeEvents).toEqual(contentTypeEvents);
    });

    test('Events selected for every content type are not saved per content type', async () => {
      const { webhook } = await createWebhook({
        events: ['entry.create'],
        contentTypeEvents: { [ARTICLE_UID]: ['entry.create', 'entry.update'], [PAGE_UID]: [] },
      });

      expect(webhook.events).toEqual(['entry.create']);
      expect(webhook.contentTypeEvents).toEqual({ [ARTICLE_UID]: ['entry.update'] });
    });

    test('Updating a webhook without content type events keeps the saved ones', async () => {
      const { webhook: createdWebhook } = await createWebhook({
        contentTypeEvents: { [ARTICLE_UID]: ['entry.create'] },
      });

      const { webhook, status } = await updateWebhook(createdWebhook.id, { name: 'renamed' });

      expect(status).toBe(200);
      expect(webhook).toMatchObject({
        name: 'renamed',
        contentTypeEvents: { [ARTICLE_UID]: ['entry.create'] },
      });
    });

    test('Can not select events for a content type that does not exist', async () => {
      const contentTypeEvents = { 'api::unknown.unknown': ['entry.create'] };
      const { status } = await createWebhook({ contentTypeEvents });

      expect(status).toBe(400);

      const { webhook: createdWebhook } = await createWebhook({});
      const { status: updateStatus } = await updateWebhook(createdWebhook.id, {
        contentTypeEvents,
      });

      expect(updateStatus).toBe(400);
    });

    test('Can not select an unsupported event for a content type', async () => {
      const { status } = await createWebhook({
        contentTypeEvents: { [ARTICLE_UID]: ['entry.unknown'] },
      });

      expect(status).toBe(400);
    });

    test.each([[['entry.create']], [{ [ARTICLE_UID]: 'entry.create' }], ['entry.create']])(
      'Can not create a webhook with invalid content type events (%j)',
      async (contentTypeEvents: unknown) => {
        const { status } = await createWebhook({ contentTypeEvents });

        expect(status).toBe(400);
      }
    );

    test('Entry events are sent according to the events selected per content type', async () => {
      const perContentType: WebhookReceiver = await createWebhookReceiver();
      const all: WebhookReceiver = await createWebhookReceiver();

      const getDeliveries = (receiver: WebhookReceiver) =>
        receiver.calls
          .map((call) => {
            const { event, uid } = call.body as { event: string; uid: string };
            return `${event} ${uid}`;
          })
          .sort();

      try {
        // For each event, webhooks are sent one after the other, in the order they were created.
        // So once the second webhook received an event, the first one was already handled.
        const perContentTypeWebhook = await createWebhook({
          url: perContentType.url,
          events: [],
          contentTypeEvents: { [ARTICLE_UID]: ['entry.create'], [PAGE_UID]: ['entry.update'] },
        });
        expect(perContentTypeWebhook.status).toBe(201);
        const allWebhook = await createWebhook({
          url: all.url,
          events: ['entry.create', 'entry.update'],
        });
        expect(allWebhook.status).toBe(201);

        const page = await documents<{ documentId: string }>(ctx.server, PAGE_UID, 'create', {
          data: { name: 'page' },
        });
        const article = await documents<{ documentId: string }>(ctx.server, ARTICLE_UID, 'create', {
          data: { name: 'article' },
        });

        await documents(ctx.server, PAGE_UID, 'update', {
          documentId: page.documentId,
          data: { name: 'updated' },
        });
        await documents(ctx.server, ARTICLE_UID, 'update', {
          documentId: article.documentId,
          data: { name: 'updated' },
        });

        await vi.waitFor(() => expect(all.calls).toHaveLength(4), { timeout: 10_000 });

        expect(getDeliveries(all)).toEqual([
          `entry.create ${ARTICLE_UID}`,
          `entry.create ${PAGE_UID}`,
          `entry.update ${ARTICLE_UID}`,
          `entry.update ${PAGE_UID}`,
        ]);
        expect(getDeliveries(perContentType)).toEqual([
          `entry.create ${ARTICLE_UID}`,
          `entry.update ${PAGE_UID}`,
        ]);
      } finally {
        await perContentType.close();
        await all.close();
      }
    });
  });
});
