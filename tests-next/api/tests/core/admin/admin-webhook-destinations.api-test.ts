import { afterEach, describe, expect, test } from 'vitest';

import { scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, createWebhookReceiver, setupApp, SUPER_ADMIN } from '../../helpers';

/**
 * The defaults of `server.webhooks.destinationChecks` depend on NODE_ENV and are read when the
 * server starts, so each case boots its own server.
 */
const startStrapi = async (name: string, destinationChecks?: Record<string, boolean>) => {
  const { server } = await setupApp({
    name: `admin-webhook-destinations-${name}`,
    env: { NODE_ENV: 'production' },
    scaffold(app) {
      if (destinationChecks) {
        scaffoldConfig(app, 'server', { webhooks: { destinationChecks } });
      }
    },
  });

  return createAdminClient(server, SUPER_ADMIN);
};

const webhook = { name: 'test', headers: {}, events: [] };

describe('Admin API Webhooks destination checks in production', () => {
  afterEach(stopAllServers);

  test('Can not create a webhook with a local, private or link-local url by default', async () => {
    const rq = await startStrapi('default');

    for (const url of [
      'http://localhost:1337',
      'http://10.0.0.5/hook',
      'http://169.254.169.254/latest/meta-data',
    ]) {
      const res = await rq.post('/admin/webhooks', { body: { ...webhook, url } });

      expect(res.status).toBe(400);
    }
  });

  // https://github.com/strapi/strapi/issues/26876
  test('Creates and sends a webhook to a local url when the checks are off', async () => {
    const rq = await startStrapi('off', {
      blockLoopback: false,
      blockPrivateNetworks: false,
      blockLinkLocal: false,
    });
    const receiver = await createWebhookReceiver();

    try {
      const privateRes = await rq.post('/admin/webhooks', {
        body: { ...webhook, url: 'http://10.0.0.5/hook' },
      });

      expect(privateRes.status).toBe(201);

      const res = await rq.post('/admin/webhooks', {
        body: { ...webhook, url: `${receiver.url}/hook` },
      });

      expect(res.status).toBe(201);

      const trigger = await rq.post(`/admin/webhooks/${res.body.data.id}/trigger`);

      expect(trigger.status).toBe(200);
      expect(trigger.body.data).toEqual({ statusCode: 200 });
      expect(receiver.calls).toHaveLength(1);
      expect(receiver.calls[0].headers['x-strapi-event']).toBe('trigger-test');
    } finally {
      await receiver.close();
    }
  });
});
