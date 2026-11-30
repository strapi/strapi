import { describe, test, expect, vi } from 'vitest';
import type { Core, Schema } from '@strapi/types';
import qs from 'qs';

import { CoreContentTypeRouteValidator } from '../content-type';

// The private-attribute helpers read the `strapi` global; declare it so they take the
// uncached path instead of throwing a ReferenceError.
vi.stubGlobal('strapi', undefined);

/**
 * Requests the content API accepts at runtime (query parsing in `convert-query-params`,
 * query validation in `validate/validators`, body validation in the entity validator).
 * The route request schemas must accept them too, and parsing must not change them.
 */

const article = {
  uid: 'api::article.article',
  modelType: 'contentType',
  kind: 'collectionType',
  options: { draftAndPublish: true },
  attributes: {
    title: { type: 'string' },
    slug: { type: 'uid', targetField: 'title' },
    views: { type: 'integer' },
    rating: { type: 'float' },
    price: { type: 'decimal' },
    bigCount: { type: 'biginteger' },
    isFeatured: { type: 'boolean', default: false },
    publishDate: { type: 'date' },
    author: { type: 'relation', relation: 'manyToOne', target: 'api::author.author' },
    tags: { type: 'relation', relation: 'manyToMany', target: 'api::tag.tag' },
    blocks: { type: 'dynamiczone', components: ['shared.quote'] },
    // System attribute added by Strapi to draft & publish content types
    publishedAt: {
      type: 'datetime',
      configurable: false,
      writable: true,
      visible: true,
      default() {
        return new Date();
      },
    },
  },
} as unknown as Schema.ContentType;

const strapi = {
  getModel: vi.fn(() => article),
} as unknown as Core.Strapi;

const validator = new CoreContentTypeRouteValidator(strapi, 'api::article.article');

/** Parses a query string the way Koa does for `ctx.query` */
const parseQuery = (queryString: string) => qs.parse(queryString);

describe('CoreContentTypeRouteValidator accepts valid content API queries', () => {
  const query = validator.queryParams(['fields', 'populate', 'sort', 'filters']);

  test.each([
    ['fields=title'],
    ['fields=title,slug'],
    ['fields[0]=title'],
    ['fields[0]=documentId'],
    ['fields[0]=id&fields[1]=title'],
  ])('fields: %s', (queryString) => {
    const { fields } = parseQuery(queryString);

    expect(query.fields?.safeParse(fields).error).toBeUndefined();
  });

  test.each([
    ['populate=*'],
    ['populate=author'],
    ['populate=author,tags'],
    ['populate[0]=author&populate[1]=tags'],
    ['populate[author][fields][0]=name'],
    ['populate[author]=true'],
    ['populate[author][populate][0]=avatar'],
    ['populate[blocks][on][shared.quote][fields][0]=text'],
  ])('populate: %s', (queryString) => {
    const { populate } = parseQuery(queryString);

    expect(query.populate?.safeParse(populate).error).toBeUndefined();
  });

  test.each([
    ['sort=title'],
    ['sort=title:desc'],
    ['sort=title:asc,views:desc'],
    ['sort[0]=createdAt:desc'],
    ['sort[0]=title&sort[1]=views:DESC'],
    ['sort[title]=desc'],
    ['sort[author][name]=asc'],
  ])('sort: %s', (queryString) => {
    const { sort } = parseQuery(queryString);

    expect(query.sort?.safeParse(sort).error).toBeUndefined();
  });

  test.each([
    ['filters[title][$eq]=a'],
    ['filters[$or][0][title][$eq]=a&filters[$or][1][views][$gt]=10'],
    ['filters[$and][0][title][$eq]=a'],
    ['filters[author][name][$eq]=x'],
    ['filters[documentId][$eq]=wv7wthxsdxj4jvqasrg8soyl'],
    ['filters[id][$in][0]=1'],
  ])('filters: %s', (queryString) => {
    const { filters } = parseQuery(queryString);

    expect(query.filters?.safeParse(filters).error).toBeUndefined();
  });

  test('parsing keeps the query values unchanged', () => {
    const raw = parseQuery(
      'fields=title,slug&populate[author][fields][0]=name&sort=title:desc&filters[$or][0][title][$eq]=a'
    );

    expect(query.fields?.parse(raw.fields)).toEqual(raw.fields);
    expect(query.populate?.parse(raw.populate)).toEqual(raw.populate);
    expect(query.sort?.parse(raw.sort)).toEqual(raw.sort);
    expect(query.filters?.parse(raw.filters)).toEqual(raw.filters);
  });
});

describe('CoreContentTypeRouteValidator accepts valid content API bodies', () => {
  const documentId = 'wv7wthxsdxj4jvqasrg8soyl';

  test.each([
    ['JSON boolean true', { isFeatured: true }],
    ['JSON boolean false', { isFeatured: false }],
    ['boolean string', { isFeatured: 'true' }],
    ['integer', { views: 10 }],
    ['integer as numeric string', { views: '10' }],
    ['float as numeric string', { rating: '4.5' }],
    ['decimal as numeric string', { price: '9.99' }],
    ['biginteger as string', { bigCount: '9007199254740993' }],
    ['biginteger as number', { bigCount: 123 }],
    ['null clears a date', { publishDate: null }],
    ['null clears a string', { title: null }],
    ['null clears a to-one relation', { author: null }],
    ['to-one relation by documentId', { author: documentId }],
    ['to-one relation by numeric id', { author: 5 }],
    ['to-one relation by object', { author: { documentId, locale: 'fr' } }],
    ['to-one relation connect', { author: { connect: [documentId] } }],
    ['to-one relation disconnect', { author: { disconnect: [documentId] } }],
    ['to-many relation by documentIds', { tags: [documentId] }],
    ['to-many relation by numeric ids', { tags: [1, 2] }],
    [
      'to-many relation connect with position',
      { tags: { connect: [{ documentId, position: { before: documentId } }] } },
    ],
    ['to-many relation set', { tags: { set: [{ documentId, locale: 'en' }] } }],
    ['to-many relation disconnect', { tags: { disconnect: [5] } }],
    ['to-many relation connect and disconnect', { tags: { connect: [1], disconnect: [2] } }],
  ])('%s', (_label, data) => {
    expect(validator.body.safeParse({ data }).error).toBeUndefined();
    expect(validator.partialBody.safeParse({ data }).error).toBeUndefined();
  });

  test('parsing a body keeps the relation input unchanged', () => {
    const data = {
      author: { documentId, locale: 'fr', status: 'draft' },
      tags: { connect: [{ documentId, position: { end: true } }], disconnect: [2] },
    };

    expect(validator.body.parse({ data })).toEqual({ data });
  });

  test('parsing a partial update injects no default values', () => {
    expect(validator.partialBody.parse({ data: { views: 5 } })).toEqual({ data: { views: 5 } });
  });

  test('parsing a create body injects no default values', () => {
    expect(validator.body.parse({ data: { title: 'Hello' } })).toEqual({
      data: { title: 'Hello' },
    });
  });
});

describe('CoreContentTypeRouteValidator still rejects invalid content API input', () => {
  test.each([
    ['sort with an invalid order', 'sort[title]=up'],
    ['fields as an object', 'fields[title]=1'],
  ])('%s', (_label, queryString) => {
    const query = validator.queryParams(['fields', 'sort']);
    const parsed = parseQuery(queryString);
    const [key] = Object.keys(parsed) as Array<'fields' | 'sort'>;

    expect(query[key]?.safeParse(parsed[key]).success).toBe(false);
  });

  test.each([
    ['integer as non-numeric string', { views: 'ten' }],
    ['boolean as unknown string', { isFeatured: 'yes' }],
    ['relation as boolean', { author: true }],
  ])('%s', (_label, data) => {
    expect(validator.partialBody.safeParse({ data }).success).toBe(false);
  });
});
