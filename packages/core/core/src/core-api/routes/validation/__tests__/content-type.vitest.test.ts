import { describe, test, expect, vi } from 'vitest';
import type { Core, Schema } from '@strapi/types';

import { CoreContentTypeRouteValidator } from '../content-type';
import { relationToInputSchema } from '../attributes';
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

  test('to-one relation input accepts a generated document ID', () => {
    const schema = relationToInputSchema({
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::category.category',
    } as Schema.Attribute.Relation);

    expect(schema.safeParse(documentId).success).toBe(true);
  });

  test('to-many relation input accepts generated document IDs', () => {
    const schema = relationToInputSchema({
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::tag.tag',
    } as Schema.Attribute.Relation);

    expect(schema.safeParse([documentId, createDocumentId()]).success).toBe(true);
  });
});
