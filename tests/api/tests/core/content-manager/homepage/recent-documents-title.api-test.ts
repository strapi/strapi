import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { STAGE_MODEL_UID, WORKFLOW_MODEL_UID } from './utils/constants';
import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const measureUid: UID.ContentType = 'api::measure.measure';
const measureModel: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'measures',
  singularName: 'measure',
  pluralName: 'measures',
  displayName: 'Measure',
  description: '',
  draftAndPublish: true,
  attributes: {
    name: { type: 'string' },
    rank: { type: 'integer' },
    price: { type: 'decimal' },
    day: { type: 'date' },
    startsAt: { type: 'datetime' },
    active: { type: 'boolean' },
  },
};

// The old test created this role and user in the middle of its test, with the services: seeded
// here, they log in through the API
const restrictedRoleCode = 'role-recent-documents-title';
const restrictedUserInfo = {
  firstname: 'restricted',
  lastname: 'User',
  email: 'recent-documents-title.restricted@strapi.io',
  password: 'Restricted123!',
  roles: [restrictedRoleCode],
};

/**
 * The recent documents widgets render `title` as text. The configured main field can be any
 * listable attribute (integer, decimal, date, boolean…), so the endpoint must return the main
 * field value as a string. An empty value returns an empty string, which the widgets render as
 * a translated "Untitled". A main field the user cannot read falls back to the document id.
 */
describe('Homepage API - recent documents title with a non-string main field', () => {
  let ctx: TestApp;
  let rq: Rq;
  let loggedUser: { id: Data.ID };
  let filled: { documentId: Data.DocumentID };
  let empty: { documentId: Data.DocumentID };
  const getServer = () => ctx?.server;

  const setMainField = async (mainField: string) => {
    const { body } = await rq({
      method: 'GET',
      url: `/content-manager/content-types/${measureUid}/configuration`,
    });
    const { bulkable, filterable, pageSize, searchable } = body.data.contentType.settings;

    const response = await rq({
      method: 'PUT',
      url: `/content-manager/content-types/${measureUid}/configuration`,
      body: { settings: { bulkable, filterable, pageSize, searchable, mainField } },
    });
    expect(response.statusCode).toBe(200);
  };

  const getTitles = async (action: 'update' | 'publish', request: Rq = rq) => {
    const response = await request({
      method: 'GET',
      url: `/content-manager/homepage/recent-documents?action=${action}`,
    });
    expect(response.statusCode).toBe(200);

    const byDocumentId = new Map<string, unknown>(
      response.body.data.map((doc: { documentId: Data.DocumentID; title: unknown }) => [
        doc.documentId,
        doc.title,
      ])
    );

    return {
      filled: byDocumentId.get(filled.documentId),
      empty: byDocumentId.get(empty.documentId),
    };
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-homepage-recent-documents-title',
      scaffold(app) {
        scaffoldContentType(app, measureModel);
      },
      seed: {
        adminRoles: [
          {
            name: 'role-recent-documents-title',
            code: restrictedRoleCode,
            description: 'Can read measures without their name',
            permissions: [
              {
                action: 'plugin::content-manager.explorer.read',
                subject: measureUid,
                properties: { fields: ['rank'] },
              },
            ],
          },
        ],
        adminUsers: [SUPER_ADMIN, restrictedUserInfo],
      },
    });
    const admin = await createAdminClient(ctx.server, SUPER_ADMIN);
    rq = asRq(admin);
    loggedUser = admin.user;

    filled = await documents<{ documentId: Data.DocumentID }>(ctx.server, measureUid, 'create', {
      data: {
        name: 'Filled',
        rank: 42,
        price: 9.5,
        day: '2026-11-09',
        startsAt: '2026-11-09T10:30:00.000Z',
        active: false,
      },
      status: 'published',
    });
    empty = await documents<{ documentId: Data.DocumentID }>(ctx.server, measureUid, 'create', {
      data: { name: '' },
      status: 'published',
    });
  });

  afterAll(stopAllServers);

  describe.each([
    ['Last edited', 'update'],
    ['Last published', 'publish'],
  ] as const)('%s', (_widget, action) => {
    test.each([
      ['name', 'Filled'],
      ['rank', '42'],
      ['price', '9.5'],
      ['day', '2026-11-09'],
      ['startsAt', '2026-11-09T10:30:00.000Z'],
      ['active', 'false'],
    ])('returns main field %s as a string title', async (mainField, expectedTitle) => {
      await setMainField(mainField);

      const titles = await getTitles(action);

      expect(titles.filled).toBe(expectedTitle);
      // An empty main field value returns an empty title, rendered as "Untitled" by the widgets
      expect(titles.empty).toBe('');
    });
  });

  test('returns the document id when the user cannot read the main field', async () => {
    await setMainField('name');

    const restrictedRq = asRq(await createAdminClient(ctx.server, restrictedUserInfo));

    const titles = await getTitles('update', restrictedRq);

    expect(titles.filled).toBe(filled.documentId);
    expect(titles.empty).toBe(empty.documentId);
  });

  // The review workflows "Assigned to me" widget reads its titles from the same content manager
  // query, through an EE endpoint
  describeIfFeature('review-workflows', getServer, 'Assigned to me', () => {
    let workflow: { id: Data.ID };

    beforeAll(async () => {
      const stage = await queryDb<{ id: Data.ID }>(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage' },
      });
      workflow = await queryDb<{ id: Data.ID }>(ctx.server, WORKFLOW_MODEL_UID, 'create', {
        data: { contentTypes: [], name: 'recent-documents-title', stages: [stage.id] },
      });
      const workflowResponse = await rq({
        method: 'PUT',
        url: `/review-workflows/workflows/${workflow.id}`,
        body: { data: { contentTypes: [measureUid] } },
      });
      expect(workflowResponse.statusCode).toBe(200);

      const user = loggedUser;
      for (const document of [filled, empty]) {
        const assigneeResponse = await rq({
          method: 'PUT',
          url: `/review-workflows/content-manager/collection-types/${measureUid}/${document.documentId}/assignee`,
          body: { data: { id: user.id } },
        });
        expect(assigneeResponse.statusCode).toBe(200);
      }
    });

    test('returns an empty title for an empty main field', async () => {
      await setMainField('name');

      const response = await rq({
        method: 'GET',
        url: '/review-workflows/homepage/recently-assigned-documents',
      });
      expect(response.statusCode).toBe(200);

      const titles = new Map<string, unknown>(
        response.body.data.map((doc: { documentId: Data.DocumentID; title: unknown }) => [
          doc.documentId,
          doc.title,
        ])
      );
      expect(titles.get(filled.documentId)).toBe('Filled');
      // Rendered as "Untitled" by the widget, not as the document id
      expect(titles.get(empty.documentId)).toBe('');
    });
  });
});
