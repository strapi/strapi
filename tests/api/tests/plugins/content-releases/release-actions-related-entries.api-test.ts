import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { documents, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

/**
 * The entries of the release actions are sanitized with the content manager read permissions,
 * including the entries related to them.
 */

const noteUid: UID.ContentType = 'api::release-note.release-note';
const postUid: UID.ContentType = 'api::release-post.release-post';

// Can read the releases and the posts, but not the notes
const reader = {
  email: 'release-actions.related-entries@strapi.io',
  password: 'Testing123!',
  firstname: 'release',
  lastname: 'Reader',
  roles: ['release-actions-related-entries'],
};

type ReleaseActionEntry = Record<string, unknown> & { note?: Record<string, unknown> | null };
type ReleaseAction = { entry: ReleaseActionEntry | null };

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'release-actions-related',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'release-note',
        pluralName: 'release-notes',
        displayName: 'Release note',
        attributes: { label: { type: 'string' }, secretNote: { type: 'string' } },
      });
      scaffoldContentType(app, {
        singularName: 'release-post',
        pluralName: 'release-posts',
        displayName: 'Release post',
        draftAndPublish: true,
        attributes: {
          title: { type: 'string' },
          note: { type: 'relation', relation: 'manyToOne', target: noteUid },
        },
      });
    },
    seed: {
      adminRoles: [
        {
          name: 'release-actions-related-entries',
          code: 'release-actions-related-entries',
          description: 'Reads the posts, not the notes',
          permissions: [
            { action: 'plugin::content-releases.read' },
            {
              action: 'plugin::content-manager.explorer.read',
              subject: postUid,
              properties: { fields: ['title', 'note'] },
            },
          ],
        },
      ],
      adminUsers: [SUPER_ADMIN, reader],
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'cms-content-releases',
  () => ctx?.server,
  'Release actions - related entries',
  () => {
    let adminRq: Client;
    let readerRq: Client;
    let releaseId: Data.ID;

    const actionsOf = async (rq: Client) => {
      const res = await rq.get(`/content-releases/${releaseId}/actions`);

      expect(res.status).toBe(200);

      return Object.values(res.body.data as Record<string, ReleaseAction[]>).flat();
    };

    beforeAll(async () => {
      adminRq = await createAdminClient(ctx.server, SUPER_ADMIN);
      readerRq = await createAdminClient(ctx.server, reader);

      const note = await documents<{ documentId: Data.DocumentID }>(ctx.server, noteUid, 'create', {
        data: { label: 'Note label', secretNote: 'Secret note' },
      });
      const post = await documents<{ documentId: Data.DocumentID }>(ctx.server, postUid, 'create', {
        data: { title: 'Post title', note: note.documentId },
      });

      const release = await adminRq.post('/content-releases/', {
        body: { name: 'Related entries release', scheduledAt: null },
      });
      expect(release.status).toBe(201);
      releaseId = release.body.data.id;

      const action = await adminRq.post(`/content-releases/${releaseId}/actions`, {
        body: { entryDocumentId: post.documentId, contentType: postUid, type: 'publish' },
      });
      expect(action.status).toBe(201);
    });

    test('the related entries of a type the user cannot read only keep their identifiers', async () => {
      const [action] = await actionsOf(readerRq);

      expect(action.entry?.title).toBe('Post title');
      expect(action.entry?.note).toEqual(
        expect.objectContaining({ documentId: expect.any(String) })
      );
      expect(action.entry?.note).not.toHaveProperty('secretNote');
      expect(action.entry?.note).not.toHaveProperty('label');
    });

    test('the super admin gets the related entries in full', async () => {
      const [action] = await actionsOf(adminRq);

      expect(action.entry?.note).toMatchObject({ label: 'Note label', secretNote: 'Secret note' });
    });
  }
);
