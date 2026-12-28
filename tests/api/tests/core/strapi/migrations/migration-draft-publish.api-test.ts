import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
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

type Attributes = ContentTypeDefinition['attributes'];

let ctx: TestApp;
let rq: Rq;
const data: { dogs: Fixture[] } = {
  dogs: [],
};

const DOG_UID: UID.ContentType = 'api::dog.dog';

const dogModel = {
  draftAndPublish: false,
  attributes: {
    name: {
      type: 'string',
    },
    code: {
      type: 'string',
      unique: true,
    },
  },
  singularName: 'dog',
  pluralName: 'dogs',
  displayName: 'Dog',
  description: '',
};

const dogs = [
  {
    name: 'Nelson',
    code: '1',
  },
  {
    name: 'Atos',
    code: '2',
  },
];

const isISODate = (value: unknown) =>
  typeof value === 'string' &&
  /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z/.test(value) &&
  new Date(value).toISOString() === value;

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

const sortDogs = (dogs: Fixture[]) =>
  [...dogs].sort((a, b) => String(a.name).localeCompare(String(b.name)));

const groupBy = (rows: Fixture[], key: string) => {
  const groups: Record<string, Fixture[]> = {};
  rows.forEach((row) => {
    groups[row[key]] = [...(groups[row[key]] ?? []), row];
  });
  return groups;
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'migrations-migration-draft-publish',
    scaffold(app) {
      scaffoldFixtures(app);
      scaffoldContentType(app, dogModel);
    },
  });
});

afterAll(stopAllServers);

describe('Migration - draft and publish', () => {
  describe.each<[string, Attributes, Attributes]>([
    ['without table modifications', {}, {}],
    ['with table modifications', { town: { type: 'string' } }, { color: { type: 'string' } }],
  ])('%j', (testName, tableModification1, tableModification2) => {
    beforeAll(async () => {
      await restart(() => modifyContentType(dogModel));
      await queryDb(ctx.server, DOG_UID, 'deleteMany', { where: {} });

      const fixtures = await createFixtures(ctx.server, DOG_UID, dogs);
      data.dogs = sortDogs(await sanitizeFixtures(ctx.server, DOG_UID, fixtures));
    });

    describe('Enabling D&P on a content-type', () => {
      // Disabled D&P always have publishedAt attribute set to a date
      test('Published at set before enabling the feature', async () => {
        const { body } = await rq({
          url: '/content-manager/collection-types/api::dog.dog',
          method: 'GET',
        });

        expect(body.results.length).toBe(2);

        const sortedBody = sortDogs(body.results);

        sortedBody.forEach((dog, index) => {
          expect(dog).toMatchObject(data.dogs[index]);
          expect(dog.publishedAt).toSatisfy(isISODate);
        });
      });

      test('Draft versions are created after enabling the feature', async () => {
        const schema = await getContentTypeSchema(DOG_UID);

        await restart(() =>
          modifyContentType({
            ...schema,
            attributes: { ...schema.attributes, ...tableModification1 },
            draftAndPublish: true,
          })
        );

        const dogs = await queryDb<Fixture[]>(ctx.server, DOG_UID, 'findMany');

        // 2 published + 2 drafts
        expect(dogs.length).toBe(4);

        // Compare published and draft versions
        const dogsByDocumentId = groupBy(dogs, 'documentId');
        Object.values(dogsByDocumentId).forEach((versions) => {
          expect(versions.length).toBe(2);

          const publishedDog = versions.find((dog) => dog.publishedAt);
          const draftDog = versions.find((dog) => !dog.publishedAt);

          // Published dog should have a publishedAt value
          expect(draftDog?.publishedAt).toBe(null);
          // Updated at value should be the same
          expect(draftDog?.updatedAt).toBe(publishedDog?.updatedAt);
        });

        data.dogs = sortDogs(dogs.filter((dog) => dog.publishedAt));
      });
    });

    describe('Disabling D&P on a content-type', () => {
      test('publishedAt after disabling the feature + draft removed', async () => {
        const res = await rq({
          method: 'POST',
          url: `/content-manager/collection-types/api::dog.dog/${data.dogs[1].documentId}/actions/unpublish`,
        });

        expect(res.statusCode).toBe(200);
        data.dogs[1] = res.body;

        const schema = await getContentTypeSchema(DOG_UID);

        await restart(() =>
          modifyContentType({
            ...schema,
            draftAndPublish: false,
            attributes: { ...schema.attributes, ...tableModification2 },
          })
        );

        // drafts should have been deleted with the migration, so we remove them
        data.dogs = data.dogs.filter(
          (dog) => dog.publishedAt !== null && dog.publishedAt !== undefined
        );

        const { body } = await rq({
          url: '/content-manager/collection-types/api::dog.dog',
          method: 'GET',
        });

        expect(body.results.length).toBe(1);
        expect(body.results[0]).toMatchObject({ name: data.dogs[0].name });
        expect(body.results[0].publishedAt).toSatisfy(isISODate);
      });

      test('Unique constraint is kept after disabling the feature', async () => {
        const dogToCreate = { code: 'sameCode' };

        let res = await rq({
          method: 'POST',
          url: `/content-manager/collection-types/api::dog.dog/`,
          body: dogToCreate,
        });

        expect(res.statusCode).toBe(201);
        expect(res.body.data).toMatchObject(dogToCreate);

        data.dogs.push(res.body);

        res = await rq({
          method: 'POST',
          url: `/content-manager/collection-types/api::dog.dog/`,
          body: dogToCreate,
        });

        expect(res.statusCode).toBe(400);
      });
    });
  });
});
