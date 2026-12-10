import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature, requireServerFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const articleUID: UID.ContentType = 'api::audit-article.audit-article';
const articleModel: ContentTypeDefinition = {
  draftAndPublish: true,
  singularName: 'audit-article',
  pluralName: 'audit-articles',
  displayName: 'Audit article',
  kind: 'collectionType',
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
  },
};

/** An `admin::audit-log` row, with its user populated. */
interface AuditLog {
  payload: unknown;
  user: { id: Data.ID } | null;
}

const actingAdmin = {
  email: 'content-audit-actor@test.com',
  firstname: 'Content',
  lastname: 'Actor',
  password: 'Password123',
};

let ctx: TestApp;
// The gated block checks its feature on this server, started in the next beforeAll
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'cm-content-manager-audit-logs',
    scaffold(app) {
      scaffoldContentType(app, articleModel);
    },
    // Requests run as an admin of our own: with only the default super admin in the
    // database, asserting the actor would prove nothing.
    seed: { adminUsers: [SUPER_ADMIN, { ...actingAdmin, roles: ['strapi-super-admin'] }] },
  });
});

afterAll(stopAllServers);

describeIfFeature('audit-logs', getServer, 'Content Manager in audit logs (api)', () => {
  let rq: Rq;
  let actingAdminId: Data.ID;

  const expectedActor = () => ({
    type: 'admin-user',
    user: { id: actingAdminId, email: actingAdmin.email, name: 'Content Actor' },
  });

  const findLogs = async (action: string) =>
    queryDb<AuditLog[]>(ctx.server, 'admin::audit-log', 'findMany', {
      where: { action },
      populate: ['user'],
      orderBy: { id: 'asc' },
    });

  // Entry events are emitted without being awaited, so the row can land after the response.
  // The row and its user link are written in two steps, so wait for both.
  const waitForLogs = async (action: string, count: number) => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const logs = await findLogs(action);
      if (logs.length >= count && logs.every((log) => log.user)) {
        return logs;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    }
    return findLogs(action);
  };

  const clearAuditLogs = async () => {
    await queryDb(ctx.server, 'admin::audit-log', 'deleteMany');
  };

  // Set up through the test plugin, a Content API route: these writes produce no audit rows.
  const createPublishedArticle = async (title: string) => {
    const en = await documents<{ documentId: Data.DocumentID }>(ctx.server, articleUID, 'create', {
      data: { title },
      locale: 'en',
    });
    await documents(ctx.server, articleUID, 'update', {
      documentId: en.documentId,
      data: { title: `${title} (fr)` },
      locale: 'fr',
    });
    await documents(ctx.server, articleUID, 'publish', {
      documentId: en.documentId,
      locale: '*',
    });

    // A draft that differs from the published version, so there is something to discard.
    await documents(ctx.server, articleUID, 'update', {
      documentId: en.documentId,
      data: { title: 'edited' },
      locale: 'fr',
    });

    return en.documentId;
  };

  const draftDiscardRow = (documentId: Data.DocumentID, locale: string) => ({
    action: 'entry.draft-discard',
    date: expect.any(String),
    actor: expectedActor(),
    origin: 'admin-panel',
    resource: { type: 'entry', uid: articleUID, id: documentId },
    details: { locale },
  });

  beforeAll(async () => {
    const client = await createAdminClient(ctx.server, actingAdmin);
    actingAdminId = client.user.id;

    rq = asRq(client);

    const res = await rq({
      method: 'POST',
      url: '/i18n/locales',
      body: { code: 'fr', name: 'French (fr)', isDefault: false },
    });
    expect(res.statusCode).toBe(200);
  });

  beforeEach(clearAuditLogs);

  describe('entry.draft-discard', () => {
    test('records the discarded draft with its locale', async () => {
      const documentId = await createPublishedArticle('discard');

      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${articleUID}/${documentId}/actions/discard`,
        qs: { locale: 'fr' },
      });
      expect(res.statusCode).toBe(200);

      const logs = await waitForLogs('entry.draft-discard', 1);
      expect(logs).toHaveLength(1);
      expect(logs[0].user?.id).toBe(actingAdminId);
      expect(logs[0].payload).toEqual(draftDiscardRow(documentId, 'fr'));
      expect(JSON.stringify(logs[0].payload)).not.toContain('edited');
    });

    test('records the discard next to the unpublish when unpublishing with discardDraft', async () => {
      const documentId = await createPublishedArticle('unpublish');

      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${articleUID}/${documentId}/actions/unpublish`,
        qs: { locale: 'fr' },
        body: { discardDraft: true },
      });
      expect(res.statusCode).toBe(200);

      const logs = await waitForLogs('entry.draft-discard', 1);
      expect(logs.map((log) => log.payload)).toEqual([draftDiscardRow(documentId, 'fr')]);
      expect(await waitForLogs('entry.unpublish', 1)).toHaveLength(1);
    });
  });

  describe('entry.history.restore', () => {
    const entryUrl = `/content-manager/collection-types/${articleUID}`;

    // The history routes only exist when the licence includes content history.
    beforeAll(async () => {
      await requireServerFeature(ctx.server, 'cms-content-history');
    });

    test('records the restored version next to the entry update', async () => {
      const created = await rq({
        method: 'POST',
        url: entryUrl,
        qs: { locale: 'en' },
        body: { title: 'first' },
      });
      expect(created.statusCode).toBe(201);
      const { documentId } = created.body.data;

      const updated = await rq({
        method: 'PUT',
        url: `${entryUrl}/${documentId}`,
        qs: { locale: 'en' },
        body: { title: 'second' },
      });
      expect(updated.statusCode).toBe(200);

      const versions = await rq({
        method: 'GET',
        url: '/content-manager/history-versions',
        qs: { contentType: articleUID, documentId, locale: 'en' },
      });
      const oldest = versions.body.data.at(-1);
      await clearAuditLogs();

      const res = await rq({
        method: 'PUT',
        url: `/content-manager/history-versions/${oldest.id}/restore`,
        body: { contentType: articleUID },
      });
      expect(res.statusCode).toBe(200);

      const logs = await waitForLogs('entry.history.restore', 1);
      expect(logs).toHaveLength(1);
      expect(logs[0].user?.id).toBe(actingAdminId);
      expect(logs[0].payload).toEqual({
        action: 'entry.history.restore',
        date: expect.any(String),
        actor: expectedActor(),
        origin: 'admin-panel',
        resource: { type: 'entry', uid: articleUID, id: documentId },
        details: {
          locale: 'en',
          version: { id: oldest.id, createdAt: new Date(oldest.createdAt).toISOString() },
        },
      });
      expect(JSON.stringify(logs[0].payload)).not.toContain('first');

      // The document update writes its own legacy row.
      expect(await waitForLogs('entry.update', 1)).toHaveLength(1);
    });

    test('writes no row for an invalid body', async () => {
      const res = await rq({
        method: 'PUT',
        url: '/content-manager/history-versions/999999/restore',
        body: {},
      });
      expect(res.statusCode).toBe(400);

      expect(await findLogs('entry.history.restore')).toHaveLength(0);
    });
  });
});
