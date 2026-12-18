// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../helpers';

/**
 * The Document Service validates its filters before it reads or writes. A `$or` or `$and` operand
 * must be a list: the database layer reads a group only from a list, and fails on any other operand
 * with an Error that REST answers with a 500.
 */

const CATEGORY_UID: UID.ContentType = 'api::dslo-category.dslo-category';
const NOTE_UID: UID.ContentType = 'api::dslo-note.dslo-note';

const categoryModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'dslo-category',
  singularName: 'dslo-category',
  pluralName: 'dslo-categories',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const noteModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'dslo-note',
  singularName: 'dslo-note',
  pluralName: 'dslo-notes',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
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
let noteTwo: Note;

const titles = (notes: Note[]) => notes.map((note) => note.title).sort();

const arrayLimitMessage = (operator: string, path: string) =>
  `Invalid operand for ${operator} at ${path}: the list has more items than the query parser's arrayLimit. Send fewer items, or raise arrayLimit in the strapi::query middleware config`;

const objectMessage = (operator: string, path: string) =>
  `Invalid operand for ${operator} at ${path}: expected a list of filters, at the root of the filters or under a relation, not an object`;

const attributeMessage = (operator: string, path: string) =>
  `Invalid operator ${operator} at ${path}: use $and and $or at the root of the filters or under a relation, not on an attribute`;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'document-service-filters-logical-object-operand',
    scaffold(app) {
      scaffoldContentType(app, categoryModel);
      scaffoldContentType(app, noteModel);
    },
    seed: {},
  });

  const category = await documents<{ documentId: Data.DocumentID }>(
    ctx.server,
    CATEGORY_UID,
    'create',
    { data: { name: 'Cat A' } }
  );

  await documents(ctx.server, NOTE_UID, 'create', {
    data: { title: 'Note 1', rank: 1, category: category.documentId },
  });
  noteTwo = await documents<Note>(ctx.server, NOTE_UID, 'create', {
    data: { title: 'Note 2', rank: 2 },
  });
});

afterAll(stopAllServers);

describe('Document Service filters with object-shaped $or and $and operands', () => {
  // Each of these filters matches at most Note 1, or fails in the database layer
  const rejectedFilters: Array<[string, Record<string, unknown>, string]> = [
    [
      'an index-keyed $or',
      { $or: { 0: { title: 'Note 1' }, 1: { rank: 1 } } },
      arrayLimitMessage('$or', '$or'),
    ],
    ['a sparse $and', { $and: { 100: { title: 'Note 1' } } }, arrayLimitMessage('$and', '$and')],
    ['a $or keyed by an attribute', { $or: { title: 'Note 1' } }, objectMessage('$or', '$or')],
    [
      'a sparse $or in a relation filter',
      { category: { $or: { 100: { name: 'Cat A' } } } },
      arrayLimitMessage('$or', 'category.$or'),
    ],
    [
      'a $and keyed by an attribute under $not',
      { $not: { $and: { title: 'Note 2' } } },
      objectMessage('$and', '$not.$and'),
    ],
    ['a $or keyed by an operator', { $or: { $eq: 'Note 1' } }, objectMessage('$or', '$or')],
    [
      'a $and keyed by an operator with an index-keyed operand',
      { $and: { $eq: { 0: 'Note 1', 100: 'x' } } },
      // The object operand check of a root operator sees the index-keyed `$eq` operand first
      arrayLimitMessage('$eq', '$and'),
    ],
    [
      'a $or keyed by an operator in a relation filter',
      { category: { $or: { $not: { name: 'Cat A' } } } },
      objectMessage('$or', 'category.$or'),
    ],
    [
      'the operator map of $and on a scalar attribute',
      { title: { $and: { $eq: 'Note 1' } } },
      objectMessage('$and', 'title.$and'),
    ],
    // The database layer has no attribute level $or / $and, a list included
    [
      'a $or list on a scalar attribute',
      { title: { $or: [{ $eq: 'Note 1' }, { $eq: 'Note 2' }] } },
      attributeMessage('$or', 'title.$or'),
    ],
    [
      'a $or list on an attribute of a relation',
      { category: { name: { $or: [{ $eq: 'Cat A' }] } } },
      attributeMessage('$or', 'category.name.$or'),
    ],
  ];

  describe.each(['findMany', 'findFirst', 'count'] as const)('%s', (method) => {
    test.each(rejectedFilters)('throws a ValidationError for %s', async (_, filters, message) => {
      const error = await documents(ctx.server, NOTE_UID, method, { filters }).catch(
        (e: unknown) => e
      );

      expect(error).toMatchObject({ name: 'ValidationError' });
      expect(error).toMatchObject({ message: expect.stringContaining(message) });
    });
  });

  const acceptedFilters: Array<[string, Record<string, unknown>, string[]]> = [
    ['a $or list', { $or: [{ title: 'Note 1' }, { rank: { $gt: 1 } }] }, ['Note 1', 'Note 2']],
    ['a $and list in a relation filter', { category: { $and: [{ name: 'Cat A' }] } }, ['Note 1']],
    ['a $or list of operator filters', { $or: [{ $not: { title: 'Note 1' } }] }, ['Note 2']],
    [
      'the operator map of $not on a scalar attribute',
      { title: { $not: { $eq: 'Note 1' } } },
      ['Note 2'],
    ],
    ['an empty $or', { $or: {} }, ['Note 1', 'Note 2']],
  ];

  test.each(acceptedFilters)('findMany accepts %s', async (_, filters, expected) => {
    const notes = await documents<Note[]>(ctx.server, NOTE_UID, 'findMany', { filters });

    expect(titles(notes)).toEqual(expected);
  });

  // The $or / $and check skips a $null / $notNull operand: query conversion reads it, and rejects one
  // that is not a boolean
  test.each([
    ['a $or in a $null operand', { title: { $null: { $or: { $eq: 1 } } } }],
    ['a $and in a $notNull operand', { title: { $notNull: { $and: { a: 1 } } } }],
  ])('findMany throws the $null operand error for %s', async (_, filters) => {
    const error = await documents(ctx.server, NOTE_UID, 'findMany', { filters }).catch(
      (e: unknown) => e
    );

    expect(error).toMatchObject({ name: 'ValidationError' });
    expect(error).toMatchObject({
      message: expect.stringContaining(
        'Invalid boolean, expected one of true, t, 1, false, f, 0 (case-insensitive)'
      ),
    });
  });

  // Runs last: validation must throw before the delete runs, so no document the filter does not match
  // is removed
  test('delete throws before it deletes a document the filter does not match', async () => {
    const error = await documents(ctx.server, NOTE_UID, 'delete', {
      documentId: noteTwo.documentId,
      filters: { $and: { $eq: { 0: 'Note 1', 100: 'x' } } },
    }).catch((e: unknown) => e);

    expect(error).toMatchObject({ name: 'ValidationError' });
    expect(error).toMatchObject({
      message: expect.stringContaining(arrayLimitMessage('$eq', '$and')),
    });

    const remaining = await documents<Note[]>(ctx.server, NOTE_UID, 'findMany');
    expect(titles(remaining)).toEqual(['Note 1', 'Note 2']);
  });
});
