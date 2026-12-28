import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const noteUid: UID.ContentType = 'api::hidden-main-field-note.hidden-main-field-note';
const noteModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'hidden-main-field-note',
  pluralName: 'hidden-main-field-notes',
  displayName: 'Hidden main field note',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    body: { type: 'string' },
  },
  // The default main field is the first string attribute, here hidden from the admin
  config: {
    attributes: {
      title: { hidden: true },
    },
  },
};

/**
 * A main field hidden with `config.attributes.<field>.hidden` is dropped from the homepage
 * query fields. The widgets still load, and use the document id as the title.
 */
describe('Homepage API - main field hidden in the content type config', () => {
  let ctx: TestApp;
  let rq: Rq;
  let note: { documentId: Data.DocumentID };
  const getServer = () => ctx?.server;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-homepage-hidden-main-field',
      scaffold(app) {
        scaffoldContentType(app, noteModel);
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    note = await documents<{ documentId: Data.DocumentID }>(ctx.server, noteUid, 'create', {
      data: { title: 'Hidden title', body: 'Body' },
    });
  });

  afterAll(stopAllServers);

  test('recent documents use the document id as the title', async () => {
    const response = await rq({
      method: 'GET',
      url: '/content-manager/homepage/recent-documents?action=update',
    });

    expect(response.statusCode).toBe(200);

    const recent = response.body.data.find(
      (doc: { documentId: Data.DocumentID }) => doc.documentId === note.documentId
    );
    expect(recent.title).toBe(note.documentId);
  });

  describeIfFeature('review-workflows', getServer, 'Assigned to me', () => {
    test('recently assigned documents load', async () => {
      const response = await rq({
        method: 'GET',
        url: '/review-workflows/homepage/recently-assigned-documents',
      });

      expect(response.statusCode).toBe(200);
    });
  });
});
