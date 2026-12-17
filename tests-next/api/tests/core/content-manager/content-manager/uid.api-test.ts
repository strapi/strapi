import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

// Helpers.
import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
const uid: UID.ContentType = 'api::uid-model.uid-model';

const model: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'uid-model',
  singularName: 'uid-model',
  pluralName: 'uid-models',
  attributes: {
    title: {
      type: 'string',
    },
    slug: {
      type: 'uid',
      targetField: 'title',
    },
    otherField: {
      type: 'integer',
    },
  },
};

const articleUid: UID.ContentType = 'api::uid-article.uid-article';

const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'uid-article',
  singularName: 'uid-article',
  pluralName: 'uid-articles',
  draftAndPublish: true,
  attributes: {
    title: {
      type: 'string',
    },
    slug: {
      type: 'uid',
      targetField: 'title',
    },
  },
};

describe('Content Manager single types', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-content-manager-uid',
      scaffold(app) {
        scaffoldContentType(app, model);
        scaffoldContentType(app, articleModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  describe('Generate UID', () => {
    test('Throws if input is not provided', async () => {
      const res = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {},
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 400,
          name: 'ValidationError',
          message: 'Invalid input: expected string, received undefined',
          details: {
            errors: [
              {
                path: ['contentTypeUID'],
                message: 'Invalid input: expected string, received undefined',
                name: 'ValidationError',
              },
              {
                path: ['field'],
                message: 'Invalid input: expected string, received undefined',
                name: 'ValidationError',
              },
              {
                path: ['data'],
                message: 'Invalid input: expected object, received undefined',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });

    test('Throws when contentType is not found', async () => {
      const res = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: 'non-existent',
          field: 'slug',
          data: {},
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 400,
          name: 'ValidationError',
          message: 'ContentType not found',
          details: {},
        },
      });
    });

    test('Throws when field is not a uid field', async () => {
      const res = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'otherField',
          data: {},
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 400,
          name: 'ValidationError',
          message: 'otherField must be a valid `uid` attribute',
          details: {},
        },
      });
    });

    test('Generates a unique field when targetField is empty', async () => {
      const res = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          data: {},
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toBe('uid-model');

      const created = await rq({
        url: `/content-manager/collection-types/${uid}`,
        method: 'POST',
        body: {
          slug: res.body.data,
        },
      });
      expect(created.statusCode).toBe(201);

      const secondRes = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          data: {},
        },
      });

      expect(secondRes.statusCode).toBe(200);
      expect(secondRes.body.data).toBe('uid-model-1');
    });

    test('Generates a unique field based on targetField', async () => {
      const res = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          data: {
            title: 'This is a super title',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toBe('this-is-a-super-title');

      const created = await rq({
        url: `/content-manager/collection-types/${uid}`,
        method: 'POST',
        body: {
          slug: res.body.data,
        },
      });
      expect(created.statusCode).toBe(201);

      const secondRes = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          data: {
            title: 'This is a super title',
          },
        },
      });

      expect(secondRes.statusCode).toBe(200);
      expect(secondRes.body.data).toBe('this-is-a-super-title-1');
    });

    test('Avoids collisions with already generated uids', async () => {
      const res = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          data: {
            title: 'My title',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toBe('my-title');

      const created = await rq({
        url: `/content-manager/collection-types/${uid}`,
        method: 'POST',
        body: {
          slug: res.body.data,
        },
      });
      expect(created.statusCode).toBe(201);

      const secondRes = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          data: {
            title: 'My title',
          },
        },
      });

      expect(secondRes.statusCode).toBe(200);
      expect(secondRes.body.data).toBe('my-title-1');

      const createdSecond = await rq({
        url: `/content-manager/collection-types/${uid}`,
        method: 'POST',
        body: {
          slug: secondRes.body.data,
        },
      });
      expect(createdSecond.statusCode).toBe(201);

      const thridRes = await rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          data: {
            title: 'My title 1',
          },
        },
      });

      expect(thridRes.statusCode).toBe(200);
      expect(thridRes.body.data).toBe('my-title-1-1');
    });
  });

  describe('Check UID availability', () => {
    test('Throws if input is not provided', async () => {
      const res = await rq({
        url: `/content-manager/uid/check-availability`,
        method: 'POST',
        body: {},
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 400,
          name: 'ValidationError',
          message: 'Invalid input: expected string, received undefined',
          details: {
            errors: [
              {
                path: ['contentTypeUID'],
                message: 'Invalid input: expected string, received undefined',
                name: 'ValidationError',
              },
              {
                path: ['field'],
                message: 'Invalid input: expected string, received undefined',
                name: 'ValidationError',
              },
              {
                path: ['value'],
                message: 'Invalid input: expected string, received undefined',
                name: 'ValidationError',
              },
            ],
          },
        },
      });
    });

    test('Throws on invalid uid value', async () => {
      const res = await rq({
        url: `/content-manager/uid/check-availability`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          value: 'Invalid UID valuéééé',
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 400,
          name: 'ValidationError',
          message: 'Must match the custom regex or the default one "/^[A-Za-z0-9-_.~]*$/"',
          details: {
            errors: [
              {
                message: 'Must match the custom regex or the default one "/^[A-Za-z0-9-_.~]*$/"',
                name: 'ValidationError',
                path: ['value'],
              },
            ],
          },
        },
      });
    });

    test('Throws when contentType is not found', async () => {
      const res = await rq({
        url: `/content-manager/uid/check-availability`,
        method: 'POST',
        body: {
          contentTypeUID: 'non-existent',
          field: 'slug',
          value: 'some-slug',
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        data: null,
        error: {
          details: {},
          message: 'ContentType not found',
          name: 'ValidationError',
          status: 400,
        },
      });
    });

    test('Throws when field is not a uid field', async () => {
      const res = await rq({
        url: `/content-manager/uid/check-availability`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'otherField',
          value: 'some-slug',
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          details: {},
          message: 'otherField must be a valid `uid` attribute',
          name: 'ValidationError',
          status: 400,
        },
      });
    });

    test('Checks availability', async () => {
      const res = await rq({
        url: `/content-manager/uid/check-availability`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          value: 'some-available-slug',
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        isAvailable: true,
        suggestion: null,
      });
    });

    test('Gives a suggestion when not available', async () => {
      // create data
      const created = await rq({
        url: `/content-manager/collection-types/${uid}`,
        method: 'POST',
        body: {
          slug: 'custom-slug',
        },
      });
      expect(created.statusCode).toBe(201);

      const res = await rq({
        url: `/content-manager/uid/check-availability`,
        method: 'POST',
        body: {
          contentTypeUID: uid,
          field: 'slug',
          value: 'custom-slug',
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        isAvailable: false,
        suggestion: 'custom-slug-1',
      });
    });
  });

  describe('With a slug used only by a published entry', () => {
    let documentId: string;

    const checkAvailability = (body: Record<string, unknown>) =>
      rq({
        url: `/content-manager/uid/check-availability`,
        method: 'POST',
        body: { contentTypeUID: articleUid, field: 'slug', ...body },
      });

    const generate = (body: Record<string, unknown>) =>
      rq({
        url: `/content-manager/uid/generate`,
        method: 'POST',
        body: { contentTypeUID: articleUid, field: 'slug', ...body },
      });

    beforeAll(async () => {
      const published = await rq({
        url: `/content-manager/collection-types/${articleUid}/actions/publish`,
        method: 'POST',
        body: { title: 'First post', slug: 'first-post' },
      });
      expect(published.statusCode).toBe(200);
      documentId = published.body.data.documentId;

      const renamed = await rq({
        url: `/content-manager/collection-types/${articleUid}/${documentId}`,
        method: 'PUT',
        body: { title: 'First post', slug: 'first-post-v2' },
      });
      expect(renamed.statusCode).toBe(200);
    });

    test('Is not available for another entry, which could not publish it', async () => {
      const res = await checkAvailability({ value: 'first-post' });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ isAvailable: false, suggestion: 'first-post-1' });

      const publish = await rq({
        url: `/content-manager/collection-types/${articleUid}/actions/publish`,
        method: 'POST',
        body: { title: 'Hello again', slug: 'first-post' },
      });
      expect(publish.statusCode).toBe(400);
    });

    test('Is not generated for another entry', async () => {
      const res = await generate({ data: { title: 'First post' } });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toBe('first-post-1');
    });

    test('Stays available for the entry that published it', async () => {
      const available = await checkAvailability({ value: 'first-post', documentId });
      expect(available.body).toEqual({ isAvailable: true, suggestion: null });

      const generated = await generate({ data: { title: 'First post' }, documentId });
      expect(generated.body.data).toBe('first-post');

      const publish = await rq({
        url: `/content-manager/collection-types/${articleUid}/${documentId}/actions/publish`,
        method: 'POST',
        body: { title: 'First post', slug: 'first-post' },
      });
      expect(publish.statusCode).toBe(200);
    });
  });
});
