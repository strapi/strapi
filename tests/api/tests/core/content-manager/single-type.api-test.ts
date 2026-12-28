import type { UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

// Helpers.
import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

let ctx: TestApp;
let rq: Rq;
const MODEL_UID: UID.SingleType = 'api::single-type-model.single-type-model';

const ct: ContentTypeDefinition = {
  kind: 'singleType',
  displayName: 'single-type-model',
  singularName: 'single-type-model',
  pluralName: 'single-type-models',
  draftAndPublish: true,
  attributes: {
    title: {
      type: 'string',
    },
  },
};

// The rows the tests read
type Row = { title: string; publishedAt: string | null };

const createOrUpdate = async (data: Record<string, unknown>) => {
  return rq({
    url: `/content-manager/single-types/${MODEL_UID}`,
    method: 'PUT',
    body: data,
  });
};

const find = async () => {
  return rq({
    url: `/content-manager/single-types/${MODEL_UID}`,
    method: 'GET',
  });
};

const deleteSingleType = async () => {
  return rq({
    url: `/content-manager/single-types/${MODEL_UID}`,
    method: 'DELETE',
  });
};

const publish = async (data: Record<string, unknown>) => {
  return rq({
    url: `/content-manager/single-types/${MODEL_UID}/actions/publish`,
    method: 'POST',
    body: data,
  });
};

const unpublish = async (discardDraft = false) => {
  return rq({
    url: `/content-manager/single-types/${MODEL_UID}/actions/unpublish`,
    body: { discardDraft },
    method: 'POST',
  });
};

describe('Content Manager single types', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-single-type',
      scaffold(app) {
        scaffoldContentType(app, ct);
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  beforeEach(async () => {
    await queryDb(ctx.server, MODEL_UID, 'deleteMany', {});
  });

  afterAll(stopAllServers);

  test('Find single type content returns 404 when not created', async () => {
    const res = await rq({
      url: `/content-manager/single-types/${MODEL_UID}`,
      method: 'GET',
    });

    expect(res.statusCode).toBe(404);
  });

  test('Create', async () => {
    const resCreate = await createOrUpdate({ title: 'Title' });
    expect(resCreate.statusCode).toBe(200);
    expect(resCreate.body.data).toMatchObject({
      id: expect.anything(),
      title: 'Title',
    });
  });

  test('Find single type', async () => {
    const resCreate = await createOrUpdate({ title: 'Title' });
    expect(resCreate.statusCode).toBe(200);

    const resGet = await find();
    expect(resGet.statusCode).toBe(200);
    expect(resGet.body.data).toMatchObject({
      id: expect.anything(),
      title: 'Title',
    });
  });

  test('Update', async () => {
    expect((await createOrUpdate({ title: 'Title' })).statusCode).toBe(200);
    const res = await createOrUpdate({ title: 'Title-updated' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      id: expect.anything(),
      title: 'Title-updated',
    });
  });

  test('Delete', async () => {
    await createOrUpdate({ title: 'Title' });

    const delRes = await deleteSingleType();
    expect(delRes.statusCode).toBe(200);

    // Try to find the single type again to check if it was deleted
    const res = await find();
    expect(res.statusCode).toBe(404);
  });

  test('Publish and create', async () => {
    const res = await publish({ title: 'Title-created-and-published' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      id: expect.anything(),
      title: 'Title-created-and-published',
    });
    expect(res.body.data.publishedAt).not.toBe(null);
    expect(res.body.data.locale).toBe(null);

    // There should be a draft and a published entry in db
    const documents = await queryDb<Row[]>(ctx.server, MODEL_UID, 'findMany', {});

    const draftDocument = documents.find((doc) => doc.publishedAt === null);
    const publishedDocument = documents.find((doc) => doc.publishedAt !== null);

    expect(documents.length).toBe(2);
    expect(draftDocument).not.toBeUndefined();
    expect(publishedDocument).not.toBeUndefined();
  });

  test('Publish and update', async () => {
    expect((await createOrUpdate({ title: 'Title' })).statusCode).toBe(200);
    const res = await publish({ title: 'Title-updated-and-published' });

    expect(res.statusCode).toBe(200);

    // Both draft and publish versions should have been updated
    const documents = await queryDb<Row[]>(ctx.server, MODEL_UID, 'findMany', {});

    const draftDocument = documents.find((doc) => doc.publishedAt === null);
    const publishedDocument = documents.find((doc) => doc.publishedAt !== null);

    expect(documents.length).toBe(2);
    expect(draftDocument?.title).toBe('Title-updated-and-published');
    expect(publishedDocument?.title).toBe('Title-updated-and-published');
  });

  test('Unpublish', async () => {
    // Create and publish
    const publishedRes = await publish({ title: 'Title-published' });
    expect(publishedRes.statusCode).toBe(200);

    const unpublishedRes = await unpublish();
    expect(unpublishedRes.statusCode).toBe(200);

    // There should be a draft and a published entry in db
    const documents = await queryDb<Row[]>(ctx.server, MODEL_UID, 'findMany', {});

    const draftDocument = documents.find((doc) => doc.publishedAt === null);
    const publishedDocument = documents.find((doc) => doc.publishedAt !== null);

    expect(documents.length).toBe(1);
    expect(draftDocument).not.toBeUndefined();
    expect(publishedDocument).toBeUndefined();
  });

  test('Unpublish and discard draft', async () => {
    // Create and publish
    const publishedRes = await publish({ title: 'Title-published' });
    expect(publishedRes.statusCode).toBe(200);

    // Update draft
    expect((await createOrUpdate({ title: 'Title-draft' })).statusCode).toBe(200);

    // Unpublish and discard draft
    const unpublishedRes = await unpublish(true);
    expect(unpublishedRes.statusCode).toBe(200);

    // Published entry should be deleted, and draft should contain the published content
    const documents = await queryDb<Row[]>(ctx.server, MODEL_UID, 'findMany', {});

    const draftDocument = documents.find((doc) => doc.publishedAt === null);
    const publishedDocument = documents.find((doc) => doc.publishedAt !== null);

    expect(documents.length).toBe(1);
    expect(draftDocument).not.toBeUndefined();
    expect(draftDocument?.title).toBe('Title-published');
    expect(publishedDocument).toBeUndefined();
  });

  test.each<[string, boolean]>([
    ['Unpublish', false],
    ['Unpublish and discard draft', true],
  ])('%s returns 404 when the single type was never published', async (_label, discardDraft) => {
    await createOrUpdate({ title: 'Title-draft-only' });

    const res = await unpublish(discardDraft);
    expect(res.statusCode).toBe(404);

    // The draft is left as it was
    const documents = await queryDb<Row[]>(ctx.server, MODEL_UID, 'findMany', {});

    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({ title: 'Title-draft-only', publishedAt: null });
  });

  // TODO: Move to i18n tests
  test('Publish and create locale', async () => {});
});
