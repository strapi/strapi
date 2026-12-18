// Part of what this file tests is the Document Service: it calls it in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

/**
 * A plain object is never a valid operand inside an operand list, nor for an operator on a
 * relation, media or component attribute. Validation must reject it: if it gets through, query
 * conversion strips the object's keys, empties the list or drops the whole condition, and the
 * query returns every row.
 */

const CATEGORY_UID: UID.ContentType = 'api::ol-category.ol-category';
const NOTE_UID: UID.ContentType = 'api::ol-note.ol-note';

const seoComponent: ComponentDefinition = {
  uid: 'default.ol-seo',
  displayName: 'ol-seo',
  attributes: {
    metaTitle: { type: 'string' },
  },
};

const categoryModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'ol-category',
  singularName: 'ol-category',
  pluralName: 'ol-categories',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const noteModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'ol-note',
  singularName: 'ol-note',
  pluralName: 'ol-notes',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    rank: { type: 'integer' },
    cover: { type: 'media', multiple: false, allowedTypes: ['images'] },
    seo: { type: 'component', component: 'default.ol-seo', repeatable: false },
    category: {
      type: 'relation',
      relation: 'manyToOne',
      target: CATEGORY_UID,
    },
  },
};

type Note = { documentId: Data.DocumentID; title: string };

let ctx: TestApp;
let categoryId: Data.ID;
let rq: Rq;

const findNotes = (filters: Record<string, unknown>) => {
  return documents<Note[]>(ctx.server, NOTE_UID, 'findMany', { filters });
};

const getNotes = (filters: Record<string, unknown>) => {
  return rq({ method: 'GET', url: '/ol-notes', qs: { filters } });
};

const titles = (notes: Note[] | undefined) => (notes ?? []).map((note) => note.title).sort();

describe('Filtering with object operands in lists and on relation, media and component attributes', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'filtering-object-operand-lists-relations',
      scaffold(app) {
        scaffoldComponent(app, seoComponent);
        scaffoldContentType(app, categoryModel);
        scaffoldContentType(app, noteModel);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    const category = await documents<{ id: Data.ID; documentId: Data.DocumentID }>(
      ctx.server,
      CATEGORY_UID,
      'create',
      { data: { name: 'Cat A' } }
    );
    categoryId = category.id;

    const cover = await queryDb<{ id: Data.ID }>(ctx.server, 'plugin::upload.file', 'create', {
      data: {
        name: 'cover.jpg',
        folderPath: '/',
        hash: 'cover_hash',
        ext: '.jpg',
        mime: 'image/jpeg',
        size: 1,
        provider: 'local',
        url: '/uploads/cover.jpg',
      },
    });

    await documents(ctx.server, NOTE_UID, 'create', {
      data: {
        title: 'Note 1',
        rank: 1,
        cover: cover.id,
        seo: { metaTitle: 'Seo 1' },
        category: category.documentId,
      },
    });
    await documents(ctx.server, NOTE_UID, 'create', {
      data: { title: 'Note 2', rank: 2, seo: { metaTitle: 'Seo 2' } },
    });
  });

  afterAll(stopAllServers);

  // Each of these filters has no matching row. Before the fix, each one returned both rows, except
  // the scalar $or list, which the database layer answered with a 500, and the $in lists on rank and
  // category, which Postgres answered with a 500.
  const rejectedFilters: Array<[string, Record<string, unknown>]> = [
    ['an object operand in a $not list', { title: { $not: [{ $eq: { a: 1 } }] } }],
    [
      'an object operand in a $not list of several',
      { rank: { $not: [{ $eq: 3 }, { $lt: { a: 1 } }] } },
    ],
    ['an object operand on a media attribute', { cover: { $eq: { a: 1 } } }],
    ['an object operand on a component attribute', { seo: { $eq: { a: 1 } } }],
    ['an object operand on a relation attribute', { category: { $eq: { a: 1 } } }],
    ['an object operand in a nested $not list', { category: { $not: [[{ $eq: { a: 1 } }]] } }],
    ['an object operand in an $eq list', { title: { $eq: [{ $eq: { a: 1 } }] } }],
    ['an object operand under a root $not', { $not: { $eq: { a: 1 } } }],
    ['an operator map in a $notIn list', { title: { $notIn: [{ $eq: 'Note 1' }] } }],
    ['an operator map in an $in list', { rank: { $in: [{ $eq: 1 }] } }],
    ['an object in an $in list on a relation', { category: { $in: [{ id: 1 }] } }],
    [
      'an object operand in an $or list',
      { title: { $or: [{ $eq: 'Note 1' }, { $eq: { a: 1 } }] } },
    ],
    [
      'an object operand in an $and list on a relation',
      { category: { $and: [{ $eq: { a: 1 } }] } },
    ],
  ];

  describe('Document Service', () => {
    test.each(rejectedFilters)('rejects %s', async (_, filters) => {
      await expect(findNotes(filters)).rejects.toMatchObject({ name: 'ValidationError' });
    });
  });

  describe('REST', () => {
    test.each(rejectedFilters)('returns a 400 for %s', async (_, filters) => {
      const res = await getNotes(filters);

      expect(res.body.data).toBeNull();
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({ status: 400, name: 'ValidationError' });
    });

    test('names the operator and attribute of an object operand in a list', async () => {
      const res = await getNotes({ title: { $not: [{ $eq: { a: 1 } }] } });

      expect(res.body.error).toMatchObject({
        message: 'Invalid operand for $eq at title: expected a value, not an object',
      });
    });
  });

  // Operator maps in lists, and relation, media and component filters keep working.
  const acceptedFilters = (): Array<[string, Record<string, unknown>, string[]]> => [
    ['a $not list of operator maps', { title: { $not: [{ $eq: 'Note 1' }] } }, ['Note 2']],
    ['a relation id operand', { category: { $eq: categoryId } }, ['Note 1']],
    ['a relation $null operand', { category: { $null: true } }, ['Note 2']],
    ['a nested relation filter', { category: { name: { $eq: 'Cat A' } } }, ['Note 1']],
    ['a relation $in id list', { category: { $in: [categoryId] } }, ['Note 1']],
    ['a relation $notNull operand', { category: { $notNull: true } }, ['Note 1']],
    ['a media $null operand', { cover: { $null: true } }, ['Note 2']],
    ['a media $notNull operand', { cover: { $notNull: true } }, ['Note 1']],
    ['a nested media filter', { cover: { name: { $eq: 'cover.jpg' } } }, ['Note 1']],
    ['a nested component filter', { seo: { metaTitle: { $eq: 'Seo 2' } } }, ['Note 2']],
    ['a component $notNull operand', { seo: { $notNull: true } }, ['Note 1', 'Note 2']],
    [
      'a relation $or list',
      { category: { $or: [{ name: 'Cat B' }, { name: 'Cat A' }] } },
      ['Note 1'],
    ],
    // A row without a category has a null name, so neither $not form matches it
    ['a relation $not filter', { category: { $not: { name: 'Cat B' } } }, ['Note 1']],
    ['a root $not relation filter', { $not: { category: { name: 'Cat B' } } }, ['Note 1']],
  ];

  describe('legitimate operands', () => {
    test('Document Service and REST accept them', async () => {
      for (const [name, filters, expected] of acceptedFilters()) {
        expect([name, titles(await findNotes(filters))]).toEqual([name, expected]);

        const res = await getNotes(filters);

        expect([name, res.statusCode, titles(res.body.data)]).toEqual([name, 200, expected]);
      }
    });
  });
});
