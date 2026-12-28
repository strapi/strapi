import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, createContentAPIClient, setupApp, type TestApp } from '../../helpers';
import { asRq, type Rq, type RqResponse } from './utils/rq';

/**
 * A `$not` on a relation filters the related rows, like a root `$not` around the same relation
 * filter. Two such conditions, or a relation `$not` beside a root `$not`, must both apply: the
 * database layer used to keep only the last one, so the query returned rows the filter excludes.
 *
 * The Document Service is one of the APIs this file tests: it calls it through `documents()`, in
 * the server.
 */

const CATEGORY_UID: UID.ContentType = 'api::rn-category.rn-category';
const AUTHOR_UID: UID.ContentType = 'api::rn-author.rn-author';
const TAG_UID: UID.ContentType = 'api::rn-tag.rn-tag';
const NOTE_UID: UID.ContentType = 'api::rn-note.rn-note';

const namedModel = (name: string, pluralName: string): ContentTypeDefinition => ({
  kind: 'collectionType',
  displayName: name,
  singularName: name,
  pluralName,
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
});

const noteModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'rn-note',
  singularName: 'rn-note',
  pluralName: 'rn-notes',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    category: { type: 'relation', relation: 'manyToOne', target: CATEGORY_UID },
    author: { type: 'relation', relation: 'manyToOne', target: AUTHOR_UID },
    tags: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
  },
};

type Note = { documentId: Data.DocumentID; title: string };

let ctx: TestApp;
let rq: Rq;
let graphqlQuery: (query: string) => Promise<RqResponse>;

const titles = (notes: Note[] | undefined) => (notes ?? []).map((note) => note.title).sort();

describe('Filtering with $not on relations', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'filtering-relation-not',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        [
          namedModel('rn-category', 'rn-categories'),
          namedModel('rn-author', 'rn-authors'),
          namedModel('rn-tag', 'rn-tags'),
          noteModel,
        ].forEach((model) => scaffoldContentType(app, model));
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    const token = ctx.seeded.apiTokens[0].accessKey;
    rq = asRq(createContentAPIClient(ctx.server, { token }));

    const graphqlRq = asRq(createClient(ctx.server, { token }));
    graphqlQuery = (query) => graphqlRq({ url: '/graphql', method: 'POST', body: { query } });

    const create = async (uid: UID.ContentType, name: string) =>
      (
        await documents<{ documentId: Data.DocumentID }>(ctx.server, uid, 'create', {
          data: { name },
        })
      ).documentId;

    const x = await create(CATEGORY_UID, 'x');
    const y = await create(CATEGORY_UID, 'y');
    const p = await create(AUTHOR_UID, 'p');
    const q = await create(AUTHOR_UID, 'q');
    const t1 = await create(TAG_UID, 't1');
    const t2 = await create(TAG_UID, 't2');

    const notes = [
      { title: 'a1', category: x, author: p, tags: [t1, t2] },
      { title: 'a2', category: y, author: p, tags: [t2] },
      // a3 has no tags, a4 has no category
      { title: 'a3', category: y, author: q, tags: [] },
      { title: 'a4', author: q, tags: [t1] },
    ];

    for (const data of notes) {
      await documents(ctx.server, NOTE_UID, 'create', { data });
    }
  });

  afterAll(stopAllServers);

  // A row with no related row does not match a relation $not, as with a root $not
  const cases: Array<[string, Record<string, unknown>, string[]]> = [
    ['a relation $not', { category: { $not: { name: 'x' } } }, ['a2', 'a3']],
    ['the same filter under a root $not', { $not: { category: { name: 'x' } } }, ['a2', 'a3']],
    ['a to-many relation $not', { tags: { $not: { name: 't1' } } }, ['a1', 'a2']],
    ['the same to-many filter under a root $not', { $not: { tags: { name: 't1' } } }, ['a1', 'a2']],
    [
      'two relation $not filters',
      { category: { $not: { name: 'x' } }, author: { $not: { name: 'p' } } },
      ['a3'],
    ],
    [
      'a root $not beside a relation $not',
      { $not: { title: 'a2' }, category: { $not: { name: 'x' } } },
      ['a3'],
    ],
    [
      'two relation $or lists',
      { category: { $or: [{ name: 'x' }, { name: 'y' }] }, author: { $or: [{ name: 'q' }] } },
      ['a3'],
    ],
  ];

  test.each(cases)('Document Service applies %s', async (_, filters, expected) => {
    const notes = await documents<Note[]>(ctx.server, NOTE_UID, 'findMany', { filters });

    expect(titles(notes)).toEqual(expected);
  });

  test.each(cases)('REST applies %s', async (_, filters, expected) => {
    const res = await rq({ method: 'GET', url: '/rn-notes', qs: { filters } });

    expect(res.statusCode).toBe(200);
    expect(titles(res.body.data)).toEqual(expected);
  });

  test.each([
    ['a relation not', '{ category: { not: { name: { eq: "x" } } } }', ['a2', 'a3']],
    [
      'two relation not filters',
      '{ category: { not: { name: { eq: "x" } } }, author: { not: { name: { eq: "p" } } } }',
      ['a3'],
    ],
    [
      'a root not beside a relation not',
      '{ not: { title: { eq: "a2" } }, category: { not: { name: { eq: "x" } } } }',
      ['a3'],
    ],
  ])('GraphQL applies %s', async (_, filters, expected) => {
    const res = await graphqlQuery(`{ rnNotes(filters: ${filters}) { title } }`);

    expect(res.body.errors).toBeUndefined();
    expect(titles(res.body.data?.rnNotes)).toEqual(expected);
  });
});
