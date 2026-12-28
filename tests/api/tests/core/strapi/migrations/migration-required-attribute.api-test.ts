import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import {
  createFixtures,
  sanitizeFixtures,
  scaffoldFixtures,
  type Fixture,
} from '../utils/fixtures';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
const data: { dogs: Fixture[] } = {
  dogs: [],
};

const DOG_UID: UID.ContentType = 'api::dog.dog';

const dogModel = {
  attributes: {
    name: {
      type: 'string',
      required: false,
    },
  },
  draftAndPublish: true,
  singularName: 'dog',
  pluralName: 'dogs',
  displayName: 'Dog',
  description: '',
};

const dogs = [
  {
    name: null,
    publishedAt: null,
  },
  {
    name: 'Atos',
    publishedAt: null,
  },
];

const getContentTypeSchema = async (uid: UID.ContentType): Promise<ContentTypeDefinition> => {
  const res = await rq.get(`/content-type-builder/content-types/${uid}`);

  expect(res.statusCode).toBe(200);
  return res.body.data.schema;
};

const modifyContentType = (schema: ContentTypeDefinition) => scaffoldContentType(ctx.app, schema);

const restart = async (beforeStart?: () => void) => {
  await ctx.server.restart({ beforeStart });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
};

describe('Migration - required attribute', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'migrations-migration-required-attribute',
      scaffold(app) {
        scaffoldFixtures(app);
        scaffoldContentType(app, dogModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const fixtures = await createFixtures(ctx.server, DOG_UID, dogs);
    data.dogs = await sanitizeFixtures(ctx.server, DOG_UID, fixtures);
  });

  afterAll(stopAllServers);

  describe('Required: false -> true', () => {
    test('Can be null before migration', async () => {
      const { body } = await rq({
        method: 'GET',
        url: '/content-manager/collection-types/api::dog.dog',
      });
      expect(body.results.length).toBe(2);
      const dogWithNameNull = body.results.find((dog: Fixture) => dog.name === null);
      expect(dogWithNameNull).toBeTruthy();
    });

    test('Cannot publish an entry with null after migration', async () => {
      // remove null values otherwise the migration would fail

      const { statusCode, body } = await rq({
        method: 'PUT',
        url: `/content-manager/collection-types/api::dog.dog/${data.dogs[0].documentId}`,
        body: { name: 'Nelson' },
      });
      expect(statusCode).toBe(200);
      data.dogs[0] = body.data;

      // migration
      const schema = await getContentTypeSchema(DOG_UID);
      schema.attributes.name.required = true;

      await restart(() => modifyContentType(schema));

      // Try to create an entry with null
      const creationRes = await rq({
        method: 'POST',
        url: '/content-manager/collection-types/api::dog.dog',
        body: { name: null },
      });
      expect(creationRes.statusCode).toBe(201);

      const res = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/api::dog.dog/${creationRes.body.data.documentId}/actions/publish`,
      });

      expect(res.body).toMatchObject({
        data: null,
        error: {
          details: {
            errors: [
              {
                message: 'name must be a `string` type, but the final value was: `null`.',
                name: 'ValidationError',
                path: ['name'],
              },
            ],
          },
          message: 'name must be a `string` type, but the final value was: `null`.',
          name: 'ValidationError',
          status: 400,
        },
      });
    });
  });

  describe('Required: true -> false', () => {
    test('Can create an entry with null after migration', async () => {
      // migration
      const schema = await getContentTypeSchema(DOG_UID);
      schema.attributes.name.required = false;

      await restart(() => modifyContentType(schema));

      // Try to create an entry with null
      const res = await rq({
        url: `/content-manager/collection-types/api::dog.dog`,
        method: 'POST',
        body: { name: null },
      });

      expect(res.body.data).toMatchObject({ name: null });
      data.dogs.push(res.body.data);
    });
  });
});
