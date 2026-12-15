// Part of what this file tests is the Document Service: it calls it in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldDependency,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, createContentAPIClient, setupApp, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

/**
 * A plain object is never a valid operand for an operator on a scalar or JSON attribute.
 * Validation must reject it: if it gets through, query conversion strips the object's keys,
 * drops the whole condition, and the query returns every row.
 */

const CATEGORY_UID: UID.ContentType = 'api::op-category.op-category';
const NOTE_UID: UID.ContentType = 'api::op-note.op-note';

const SCRIPT = 'filtering-object-operand';

const categoryModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'op-category',
  singularName: 'op-category',
  pluralName: 'op-categories',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const noteModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'op-note',
  singularName: 'op-note',
  pluralName: 'op-notes',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    meta: { type: 'json' },
    rank: { type: 'integer' },
    category: {
      type: 'relation',
      relation: 'manyToOne',
      target: CATEGORY_UID,
    },
  },
};

type Note = { documentId: Data.DocumentID; title: string };

let ctx: TestApp;
let rq: Rq;
let rqGraphQL: Rq;

const findNotes = (filters: Record<string, unknown>) => {
  return documents<Note[]>(ctx.server, NOTE_UID, 'findMany', { filters });
};

const getNotes = (filters: Record<string, unknown>) => {
  return rq({ method: 'GET', url: '/op-notes', qs: { filters } });
};

const titles = (notes: Note[] | undefined) => (notes ?? []).map((note) => note.title).sort();

describe('Filtering with object operands on scalar and JSON attributes', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'filtering-object-operand',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldServerScript(app, path.join(__dirname, 'server/filtering-object-operand.js'));
        scaffoldContentType(app, categoryModel);
        scaffoldContentType(app, noteModel);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    const token = ctx.seeded.apiTokens[0].accessKey;
    rq = asRq(createContentAPIClient(ctx.server, { token }));
    rqGraphQL = asRq(createClient(ctx.server, { token }));

    const category = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      CATEGORY_UID,
      'create',
      { data: { name: 'Cat A' } }
    );

    await documents(ctx.server, NOTE_UID, 'create', {
      data: {
        title: 'Note 1',
        meta: { a: 1, tags: ['x'] },
        rank: 1,
        category: category.documentId,
      },
    });
    await documents(ctx.server, NOTE_UID, 'create', {
      data: { title: 'Note 2', meta: { a: 2 }, rank: 2 },
    });
  });

  afterAll(stopAllServers);

  // Each of these filters has no matching row. Before the fix, every one of them returned both rows.
  const rejectedFilters: Array<[string, Record<string, unknown>]> = [
    ['$eq with an object on a string attribute', { title: { $eq: { a: 1 } } }],
    ['$eq with an object on a JSON attribute', { meta: { $eq: { a: 999 } } }],
    ['$contains with an object on a JSON attribute', { meta: { $contains: { a: 1 } } }],
    ['an object operand nested under $not', { meta: { $not: { $eq: { a: 999 } } } }],
    ['an object operand nested under $and', { meta: { $and: { $eq: { a: 999 } } } }],
    ['an object operand whose key is an attribute name', { meta: { $eq: { title: 'x' } } }],
    ['$eq with an object on documentId', { documentId: { $eq: { a: 1 } } }],
    ['$eq with an object on id', { id: { $eq: { a: 1 } } }],
    ['an object operand on a relation id', { category: { id: { $eq: { a: 1 } } } }],
    ['an object operand on a relation documentId', { category: { documentId: { $eq: { a: 1 } } } }],
    // Read as `$null: true` (no rows) before $null / $notNull operands were read strictly
    ['$null with an object', { rank: { $null: { a: 1 } } }],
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

    // The strapi::query middleware parses the query string with an arrayLimit of 100,
    // so a longer list reaches validation as an object keyed by index
    test('returns a 400 naming arrayLimit for an $in list of 101 items', async () => {
      const ids = Array.from({ length: 101 }, (_, index) => index + 1);
      const res = await getNotes({ rank: { $in: ids } });

      expect(res.body.data).toBeNull();
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({
        status: 400,
        name: 'ValidationError',
        message:
          "Invalid operand for $in at rank: the list has more items than the query parser's arrayLimit. Send fewer items, or raise arrayLimit in the strapi::query middleware config",
      });
    });

    test('accepts an $in list of 100 items', async () => {
      const ids = Array.from({ length: 100 }, (_, index) => index + 1);
      const res = await getNotes({ rank: { $in: ids } });

      expect(res.statusCode).toBe(200);
      expect(titles(res.body.data)).toEqual(['Note 1', 'Note 2']);
    });
  });

  describe('GraphQL', () => {
    const queryNotes = (filters: string) => {
      return rqGraphQL({
        method: 'POST',
        url: '/graphql',
        body: { query: `query { opNotes(filters: ${filters}) { title } }` },
      });
    };

    test('returns a BAD_USER_INPUT error for an object operand on a JSON attribute', async () => {
      const res = await queryNotes('{ meta: { eq: { a: 999 } } }');

      expect(res.body.data?.opNotes ?? null).toBeNull();
      expect(res.body.errors?.[0]).toMatchObject({
        message: 'Invalid operand for $eq at meta: expected a value, not an object',
        extensions: { code: 'BAD_USER_INPUT' },
      });
    });

    test('accepts a scalar operand', async () => {
      const res = await queryNotes('{ title: { eq: "Note 1" } }');

      expect(res.body.errors).toBeUndefined();
      expect(titles(res.body.data?.opNotes ?? [])).toEqual(['Note 1']);
    });
  });

  // Operands that are not plain objects, and the operator map of $not, keep working.
  const acceptedFilters: Array<[string, Record<string, unknown>, string[]]> = [
    ['a scalar $eq operand', { title: { $eq: 'Note 1' } }, ['Note 1']],
    ['an implicit $eq', { title: 'Note 2' }, ['Note 2']],
    ['an $in array', { rank: { $in: [1, 2] } }, ['Note 1', 'Note 2']],
    ['a $notIn array', { rank: { $notIn: [1] } }, ['Note 2']],
    ['a $between array', { rank: { $between: [1, 1] } }, ['Note 1']],
    ['$null', { rank: { $null: true } }, []],
    ['$notNull', { rank: { $notNull: true } }, ['Note 1', 'Note 2']],
    ['the operator map of $not', { title: { $not: { $eq: 'Note 1' } } }, ['Note 2']],
    ['a nested relation filter', { category: { name: { $eq: 'Cat A' } } }, ['Note 1']],
    [
      '$and and $or arrays',
      { $or: [{ title: 'Note 1' }, { rank: { $gt: 1 } }] },
      ['Note 1', 'Note 2'],
    ],
  ];

  describe('legitimate operands', () => {
    test.each(acceptedFilters)('Document Service accepts %s', async (_, filters, expected) => {
      expect(titles(await findNotes(filters))).toEqual(expected);
    });

    test.each(acceptedFilters)('REST accepts %s', async (_, filters, expected) => {
      const res = await getNotes(filters);

      expect(res.statusCode).toBe(200);
      expect(titles(res.body.data)).toEqual(expected);
    });

    test('Document Service accepts a Date operand on a datetime attribute', async () => {
      const notes = await runInServer<Note[]>(ctx.server, SCRIPT, 'findNotesCreatedAfter', {
        time: 0,
      });

      expect(titles(notes)).toEqual(['Note 1', 'Note 2']);
    });

    // Mirrors the content types filter review workflows builds for each dialect
    test('Document Service accepts the string operand of a JSON attribute filter', async () => {
      const filters = (await runInServer<boolean>(ctx.server, SCRIPT, 'supportsOperator', {
        operator: '$jsonSupersetOf',
      }))
        ? { meta: { $jsonSupersetOf: JSON.stringify({ a: 1 }) } }
        : { meta: { $contains: '"tags"' } };

      expect(titles(await findNotes(filters))).toEqual(['Note 1']);
    });
  });
});
