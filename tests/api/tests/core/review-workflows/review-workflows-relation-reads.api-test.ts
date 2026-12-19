/**
 * Records the shape of the stage and assignee relations that the review workflows controllers and
 * the assignees service read from a document, with the same document service calls they make.
 */
import type { UID } from '@strapi/types';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { documents, queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  STAGE_MODEL_UID,
  WORKFLOW_MODEL_UID,
  ENTITY_STAGE_ATTRIBUTE,
  ENTITY_ASSIGNEE_ATTRIBUTE,
} from './constants';
import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';

const noteUid: UID.ContentType = 'api::note.note';

type Row = Record<string, any>;

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-relation-reads',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'note',
        pluralName: 'notes',
        displayName: 'Note',
        collectionName: 'notes',
        draftAndPublish: true,
        attributes: {
          title: { type: 'string' },
        },
      });
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'review-workflows',
  () => ctx?.server,
  'Review Workflows relation reads',
  () => {
    let rq: Awaited<ReturnType<typeof createAdminClient>>;
    let testWorkflow: Row;

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);

      const firstStage = await queryDb<Row>(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'First' },
      });
      const secondStage = await queryDb<Row>(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Second' },
      });
      testWorkflow = await queryDb<Row>(ctx.server, WORKFLOW_MODEL_UID, 'create', {
        data: { contentTypes: [], name: 'workflow', stages: [firstStage.id, secondStage.id] },
      });
    });

    // controllers/stages.ts updateEntity and listAvailableStages, controllers/assignees.ts updateEntity
    test('findOne with the stage populated reads the stage as null when unset and { id: number } when set', async () => {
      const note = await documents<Row>(ctx.server, noteUid, 'create', {
        data: { title: 'Unstaged' },
      });

      const unstaged = await documents<Row>(ctx.server, noteUid, 'findOne', {
        documentId: note.documentId,
        locale: undefined,
        populate: [ENTITY_STAGE_ATTRIBUTE],
      });
      expect(unstaged[ENTITY_STAGE_ATTRIBUTE]).toBeNull();

      // Assigning the content type to a workflow moves its entries to the first stage
      const { status } = await rq.put(`/review-workflows/workflows/${testWorkflow.id}`, {
        body: { data: { contentTypes: [noteUid] } },
      });
      expect(status).toBe(200);

      const staged = await documents<Row>(ctx.server, noteUid, 'findOne', {
        documentId: note.documentId,
        locale: undefined,
        populate: [ENTITY_STAGE_ATTRIBUTE],
      });
      expect(staged[ENTITY_STAGE_ATTRIBUTE]).toEqual(
        expect.objectContaining({ id: expect.any(Number) })
      );
    });

    // services/assignees.ts updateEntityAssignee
    test('update with the assignee populated reads the assignee as { id: number } when set and null when removed', async () => {
      const note = await documents<Row>(ctx.server, noteUid, 'create', {
        data: { title: 'Assigned' },
      });
      const { user } = rq;

      const assigned = await documents<Row>(ctx.server, noteUid, 'update', {
        documentId: note.documentId,
        locale: undefined,
        data: { [ENTITY_ASSIGNEE_ATTRIBUTE]: user.id },
        populate: [ENTITY_ASSIGNEE_ATTRIBUTE],
        fields: [],
      });
      expect(assigned[ENTITY_ASSIGNEE_ATTRIBUTE]).toEqual(expect.objectContaining({ id: user.id }));
      expect(assigned[ENTITY_ASSIGNEE_ATTRIBUTE].id).toEqual(expect.any(Number));

      const removed = await documents<Row>(ctx.server, noteUid, 'update', {
        documentId: note.documentId,
        locale: undefined,
        data: { [ENTITY_ASSIGNEE_ATTRIBUTE]: null },
        populate: [ENTITY_ASSIGNEE_ATTRIBUTE],
        fields: [],
      });
      expect(removed[ENTITY_ASSIGNEE_ATTRIBUTE]).toBeNull();
    });
  }
);
