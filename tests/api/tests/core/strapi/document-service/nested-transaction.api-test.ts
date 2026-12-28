// The Document Service in a `strapi.db.transaction` is what this file tests, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../helpers';

const ARTICLE_UID: UID.ContentType = 'api::nested-trx-article.nested-trx-article';

const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'nested-trx-article',
  pluralName: 'nested-trx-articles',
  displayName: 'Nested transaction article',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
  },
};

type Version = { title: string; published: boolean };

type Row = { title: string; publishedAt: string | null };

/** An error as the server script returns it (`serializeError`). */
type SerializedError = { name: string; message: string };

let ctx: TestApp;

const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
  runInServer<T>(ctx.server, 'nested-transaction', action, args);

beforeAll(async () => {
  ctx = await setupApp({
    name: 'document-service-nested-transaction',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/nested-transaction.js'));
      scaffoldContentType(app, articleModel);
    },
    seed: {},
  });

  // Publish deletes the old published version, then creates the new one, and discardDraft
  // deletes the draft, then creates a new one: failing the create makes them throw after the
  // delete
  await run('subscribeFailingCreate');
});

afterAll(stopAllServers);

/**
 * A document service write runs in a transaction of its own. Called inside another transaction,
 * its failure must undo what it wrote before it threw, even when the caller catches the error and
 * the outer transaction commits.
 */
describe('Document Service in an outer transaction', () => {
  const findVersions = async (documentId: Data.DocumentID): Promise<Version[]> => {
    const rows = await queryDb<Row[]>(ctx.server, ARTICLE_UID, 'findMany', {
      where: { documentId },
      orderBy: { id: 'asc' },
    });

    return rows.map((row) => ({ title: row.title, published: row.publishedAt !== null }));
  };

  const createPublishedDocumentWithDraft = async () => {
    const document = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      ARTICLE_UID,
      'create',
      { data: { title: 'Published' } }
    );
    await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: document.documentId });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId: document.documentId,
      data: { title: 'Draft' },
    });

    return document.documentId;
  };

  test('a publish that fails after deleting the published version keeps it', async () => {
    const documentId = await createPublishedDocumentWithDraft();
    expect(await findVersions(documentId)).toEqual(
      expect.arrayContaining([
        { title: 'Draft', published: false },
        { title: 'Published', published: true },
      ])
    );

    const { publishError } = await run<{ publishError: SerializedError | null }>(
      'publishInTransaction',
      { documentId, failCreateOf: 'published' }
    );

    expect(publishError).toMatchObject({ message: 'Failed to create the published version' });
    const versions = await findVersions(documentId);
    expect(versions).toHaveLength(2);
    expect(versions).toEqual(
      expect.arrayContaining([
        { title: 'Draft', published: false },
        { title: 'Published', published: true },
      ])
    );
  });

  test('writes of the outer transaction around the failed publish are committed', async () => {
    const documentId = await createPublishedDocumentWithDraft();

    await run('updateAndPublishInTransaction', {
      documentId,
      data: { title: 'Draft before publish' },
      failCreateOf: 'published',
    });

    expect(await findVersions(documentId)).toEqual(
      expect.arrayContaining([
        { title: 'Draft before publish', published: false },
        { title: 'Published', published: true },
      ])
    );
  });
  test('a discardDraft that fails after deleting the draft keeps it', async () => {
    const documentId = await createPublishedDocumentWithDraft();

    const { discardError } = await run<{ discardError: SerializedError | null }>(
      'discardDraftInTransaction',
      { documentId, failCreateOf: 'draft' }
    );

    expect(discardError).toMatchObject({ message: 'Failed to create the draft version' });
    const versions = await findVersions(documentId);
    expect(versions).toHaveLength(2);
    expect(versions).toEqual(
      expect.arrayContaining([
        { title: 'Draft', published: false },
        { title: 'Published', published: true },
      ])
    );
  });

  test('a failed write does not emit the events it registered', async () => {
    // create with status published emits entry.create for the draft, then publishes it
    const { created } = await run<{ created: unknown[] }>('createPublishedInTransaction', {
      data: { title: 'Never created' },
      failCreateOf: 'published',
    });

    expect(created).toEqual([]);
    expect(
      await queryDb<number>(ctx.server, ARTICLE_UID, 'count', {
        where: { title: 'Never created' },
      })
    ).toBe(0);
  });
});
