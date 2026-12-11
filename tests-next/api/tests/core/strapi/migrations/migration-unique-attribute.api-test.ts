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
      unique: false,
    },
  },
  singularName: 'dog',
  pluralName: 'dogs',
  displayName: 'Dog',
  description: '',
};

const dogs = [
  {
    name: 'Atos',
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

describe('Migration - unique attribute', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'migrations-migration-unique-attribute',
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

  describe('Unique: false -> true', () => {
    test('Can have duplicates before migration', async () => {
      const { body } = await rq({
        url: '/content-manager/collection-types/api::dog.dog',
        method: 'GET',
      });
      expect(body.results.length).toBe(2);
      expect(body.results[0].name).toEqual(body.results[1].name);
    });

    test('Cannot create a duplicated entry after migration', async () => {
      // remove duplicated values otherwise the migration would fail
      const { statusCode, body } = await rq({
        url: `/content-manager/collection-types/api::dog.dog/${data.dogs[0].documentId}`,
        method: 'PUT',
        body: { name: 'Nelson' },
      });
      expect(statusCode).toBe(200);
      data.dogs[0] = body.data;

      // migration
      const schema = await getContentTypeSchema(DOG_UID);
      schema.attributes.name.unique = true;

      await restart(() => modifyContentType(schema));

      // Try to create a duplicated entry
      const res = await rq({
        method: 'POST',
        url: '/content-manager/collection-types/api::dog.dog',
        body: { name: data.dogs[0].name },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('Unique: true -> false', () => {
    test('Can create a duplicated entry after migration', async () => {
      // migration
      const schema = await getContentTypeSchema(DOG_UID);
      schema.attributes.name.unique = false;

      await restart(() => modifyContentType(schema));

      // Try to create a duplicated entry
      const res = await rq({
        url: `/content-manager/collection-types/api::dog.dog`,
        method: 'POST',
        body: { name: data.dogs[0].name },
      });

      expect(res.body.data).toMatchObject({ name: data.dogs[0].name });
    });
  });
});
