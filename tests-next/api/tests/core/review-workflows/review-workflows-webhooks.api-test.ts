import type { UID } from '@strapi/types';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { STAGE_MODEL_UID, WORKFLOW_MODEL_UID, WORKFLOW_UPDATE_STAGE } from './constants';
import {
  createAdminClient,
  createWebhookReceiver,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
  type WebhookReceiver,
} from '../../helpers';

const productUID: UID.ContentType = 'api::product.product';

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-webhooks',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'product',
        draftAndPublish: false,
        attributes: { name: { type: 'string' } },
      });
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'review-workflows',
  () => ctx?.server,
  'Review workflows',
  () => {
    let rq: Client;
    let receiver: WebhookReceiver;
    let stageA: any;
    let stageB: any;
    let workflow: any;

    const createEntry = async (uid: UID.ContentType, data: Record<string, unknown>) => {
      const { body } = await rq.post(`/content-manager/collection-types/${uid}`, { body: data });

      return body.data;
    };

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);
      receiver = await createWebhookReceiver();

      const webhook = await rq.post('/admin/webhooks', {
        body: { name: 'receiver', url: receiver.url, headers: {}, events: [WORKFLOW_UPDATE_STAGE] },
      });
      expect(webhook.status).toBe(201);

      stageA = await queryDb(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage A' },
      });
      stageB = await queryDb(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage B' },
      });
      workflow = await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'create', {
        data: {
          contentTypes: [],
          name: 'workflow',
          stages: [stageA.id, stageB.id],
        },
      });

      // Update workflow to assign product content type
      await rq.put(`/review-workflows/workflows/${workflow.id}?populate=*`, {
        body: { data: { contentTypes: [productUID] } },
      });
    });

    afterAll(async () => {
      await receiver?.close();
    });

    test(`Updating entity stage should trigger ${WORKFLOW_UPDATE_STAGE}`, async () => {
      const entry = await createEntry(productUID, { name: 'Product' });

      const res = await rq.put(
        `/review-workflows/content-manager/collection-types/${productUID}/${entry.documentId}/stage`,
        {
          body: { data: { id: stageB.id } },
          query: { locale: entry.locale },
        }
      );
      expect(res.status).toBe(200);

      await vi.waitFor(() => expect(receiver.callsFor(WORKFLOW_UPDATE_STAGE)).toHaveLength(1), {
        timeout: 10_000,
      });
      expect(receiver.callsFor(WORKFLOW_UPDATE_STAGE)[0].body).toMatchObject({
        entity: {
          documentId: entry.documentId,
          id: entry.id,
          status: 'draft',
          locale: entry.locale,
        },
        model: 'product',
        uid: productUID,
        workflow: {
          id: workflow.id,
          stages: {
            from: {
              id: stageA.id,
              name: stageA.name,
            },
            to: {
              id: stageB.id,
              name: stageB.name,
            },
          },
        },
      });
    });
  }
);
