import type { Data, UID } from '@strapi/types';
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

const draftAndPublishUid: UID.ContentType = 'api::uid-dp-model.uid-dp-model';

const draftAndPublishModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'uid-dp-model',
  singularName: 'uid-dp-model',
  pluralName: 'uid-dp-models',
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
        scaffoldContentType(app, draftAndPublishModel);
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

    describe('When a published version still uses the uid but its draft does not', () => {
      let documentId: Data.DocumentID;

      beforeAll(async () => {
        const created = await rq({
          url: `/content-manager/collection-types/${draftAndPublishUid}`,
          method: 'POST',
          body: { title: 'First post', slug: 'first-post' },
        });
        expect(created.statusCode).toBe(201);
        documentId = created.body.data.documentId;

        const published = await rq({
          url: `/content-manager/collection-types/${draftAndPublishUid}/${documentId}/actions/publish`,
          method: 'POST',
          body: {},
        });
        expect(published.statusCode).toBe(200);

        // Rename the slug in the draft only: the published version keeps "first-post"
        const updated = await rq({
          url: `/content-manager/collection-types/${draftAndPublishUid}/${documentId}`,
          method: 'PUT',
          body: { slug: 'first-post-v2' },
        });
        expect(updated.statusCode).toBe(200);
      });

      test('Is not available for another document', async () => {
        const res = await rq({
          url: `/content-manager/uid/check-availability`,
          method: 'POST',
          body: {
            contentTypeUID: draftAndPublishUid,
            field: 'slug',
            value: 'first-post',
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
          isAvailable: false,
          suggestion: 'first-post-1',
        });
      });

      test('Is available for the document that published it', async () => {
        const res = await rq({
          url: `/content-manager/uid/check-availability`,
          method: 'POST',
          body: {
            contentTypeUID: draftAndPublishUid,
            field: 'slug',
            value: 'first-post',
            documentId,
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
          isAvailable: true,
          suggestion: null,
        });
      });

      test('Generates the value for the document that published it', async () => {
        const res = await rq({
          url: `/content-manager/uid/generate`,
          method: 'POST',
          body: {
            contentTypeUID: draftAndPublishUid,
            field: 'slug',
            data: { title: 'First post' },
            documentId,
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ data: 'first-post' });
      });

      test('Suggests a value only its own published version uses', async () => {
        // This document published "news-1", then its draft moved to "news-x"
        const own = await rq({
          url: `/content-manager/collection-types/${draftAndPublishUid}`,
          method: 'POST',
          body: { title: 'News', slug: 'news-1' },
        });
        expect(own.statusCode).toBe(201);
        const ownId = own.body.data.documentId;

        const published = await rq({
          url: `/content-manager/collection-types/${draftAndPublishUid}/${ownId}/actions/publish`,
          method: 'POST',
          body: {},
        });
        expect(published.statusCode).toBe(200);

        const updated = await rq({
          url: `/content-manager/collection-types/${draftAndPublishUid}/${ownId}`,
          method: 'PUT',
          body: { slug: 'news-x' },
        });
        expect(updated.statusCode).toBe(200);

        // Another document uses "news"
        const other = await rq({
          url: `/content-manager/collection-types/${draftAndPublishUid}`,
          method: 'POST',
          body: { title: 'News', slug: 'news' },
        });
        expect(other.statusCode).toBe(201);

        const res = await rq({
          url: `/content-manager/uid/check-availability`,
          method: 'POST',
          body: {
            contentTypeUID: draftAndPublishUid,
            field: 'slug',
            value: 'news',
            documentId: ownId,
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
          isAvailable: false,
          suggestion: 'news-1',
        });
      });
    });
  });
});
