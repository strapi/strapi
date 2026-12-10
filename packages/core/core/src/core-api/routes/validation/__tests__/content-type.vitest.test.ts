import { describe, test, expect, expectTypeOf, vi } from 'vitest';
import * as z from 'zod/v4';
import type { Core } from '@strapi/types';

import { CoreContentTypeRouteValidator } from '../content-type';
import { relationToInputSchema } from '../attributes';
import { createCoreValidator } from '../../../../factories';
import { createDocumentId } from '../../../../utils/transform-content-types-to-models';

// The private-attribute helpers read the `strapi` global; declare it so they take the
// uncached path instead of throwing a ReferenceError.
vi.stubGlobal('strapi', undefined);

describe('CoreContentTypeRouteValidator query parameters', () => {
  const strapi = {
    getModel: vi.fn(() => ({
      attributes: {
        title: { type: 'string' },
        rating: { type: 'integer' },
      },
    })),
  } as unknown as Core.Strapi;

  const validator = new CoreContentTypeRouteValidator(strapi, 'api::article.article');

  test('sort accepts sparse objects', () => {
    const { sort } = validator.queryParams(['sort']);

    expect(sort?.parse({ title: 'asc' })).toEqual({ title: 'asc' });
  });

  // Sort and filter keys can be relation paths, `id`, `documentId` or logical operators. The
  // query validator checks them against the model, so the route schema accepts any key.
  test('sort accepts relation keys', () => {
    const { sort } = validator.queryParams(['sort']);

    expect(sort?.parse({ author: { name: 'asc' } })).toEqual({ author: { name: 'asc' } });
  });

  test('filters accept attribute, relation and operator keys', () => {
    const { filters } = validator.queryParams(['filters']);

    expect(filters?.parse({ title: { $eq: 'hello' } })).toEqual({
      title: { $eq: 'hello' },
    });
    expect(filters?.parse({ $or: [{ rating: { $gt: 3 } }] })).toEqual({
      $or: [{ rating: { $gt: 3 } }],
    });
  });
});

describe('CoreContentTypeRouteValidator document IDs', () => {
  const strapi = {
    getModel: vi.fn(() => ({ attributes: { title: { type: 'string' } } })),
  } as unknown as Core.Strapi;

  const validator = new CoreContentTypeRouteValidator(strapi, 'api::article.article');

  // Strapi creates document IDs with cuid2, e.g. 'wv7wthxsdxj4jvqasrg8soyl'
  const documentId = createDocumentId();

  test('documentID accepts a generated document ID', () => {
    expect(validator.documentID.safeParse(documentId).success).toBe(true);
  });

  test('document accepts a generated documentId', () => {
    expect(validator.document.safeParse({ id: 1, documentId, title: 'Hello' }).success).toBe(true);
  });

  test('relation input accepts a generated document ID', () => {
    const schema = relationToInputSchema();

    expect(schema.safeParse(documentId).success).toBe(true);
  });

  test('relation input accepts generated document IDs', () => {
    const schema = relationToInputSchema();

    expect(schema.safeParse([documentId, createDocumentId()]).success).toBe(true);
  });
});

describe('AbstractCoreRouteValidator deprecated members', () => {
  const strapi = {
    getModel: vi.fn(() => ({
      attributes: {
        title: { type: 'string' },
        author: { type: 'relation', relation: 'manyToOne', target: 'api::author.author' },
      },
    })),
  } as unknown as Core.Strapi;

  // `factories.createCoreValidator` returns this class, so these members stay available
  const validator = createCoreValidator('api::article.article', strapi);

  test('scalar and populatable field schemas still work', () => {
    expectTypeOf(validator.scalarFieldsEnum).toEqualTypeOf<z.ZodEnum<{ [x: string]: string }>>();

    expect(validator.scalarFieldsEnum.parse('title')).toBe('title');
    expect(validator.scalarFieldsEnum.safeParse('author').success).toBe(false);
    expect(validator.populatableFieldsEnum.parse('author')).toBe('author');
    expect(validator.scalarFieldsArray.parse(['title'])).toEqual(['title']);
    expect(validator.populatableFieldsArray.parse(['author'])).toEqual(['author']);
    expect(validator.fieldRecord(z.string()).parse({ title: 'asc' })).toEqual({ title: 'asc' });
  });
});
