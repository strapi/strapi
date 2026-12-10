import { describe, test, expect, vi } from 'vitest';

import { ValidationError } from '../errors';
import { sanitizers } from '../sanitize';
import { traverseQueryFilters } from '../traverse';
import { validators } from '../validate';
import { articleModel, getModel } from './test-fixtures';

// The private-attribute helpers read the `strapi` global
vi.stubGlobal('strapi', undefined);

/**
 * The value of a scalar attribute in filters is a map of operators. The database layer rejects any
 * other key in it with a 500, a key named like an attribute of the same model included.
 */
describe('filters - keys under a scalar attribute', () => {
  const ctx = { schema: articleModel, getModel };

  test('the traversal resolves no attribute under a scalar attribute', async () => {
    const visited: Array<[string | null, string | undefined]> = [];

    await traverseQueryFilters(
      ({ path, attribute }) => {
        visited.push([path.raw, attribute?.type]);
      },
      ctx,
      { title: { title: { $eq: 'x' } }, createdBy: { firstname: { lastname: { $eq: 'y' } } } }
    );

    expect(visited).toEqual([
      ['title', 'string'],
      ['title.title', undefined],
      ['title.title.$eq', undefined],
      ['createdBy', 'relation'],
      ['createdBy.firstname', 'string'],
      ['createdBy.firstname.lastname', undefined],
      ['createdBy.firstname.lastname.$eq', undefined],
    ]);
  });

  test.each([
    ['the same attribute', { title: { title: { $eq: 'x' } } }, 'title', 'title'],
    ['a relation', { title: { createdBy: { firstname: { $eq: 'x' } } } }, 'createdBy', 'title'],
    ['an attribute under $not', { title: { $not: { title: { $eq: 'x' } } } }, 'title', 'title'],
    [
      'an attribute of a relation target',
      { createdBy: { firstname: { lastname: { $eq: 'x' } } } },
      'lastname',
      'createdBy.firstname',
    ],
    ['an attribute in a $or list', { $or: [{ title: { title: { $eq: 'x' } } }] }, 'title', 'title'],
    ['id', { title: { id: { $eq: 1 } } }, 'id', 'title'],
    ['documentId', { title: { documentId: { $eq: 'x' } } }, 'documentId', 'title'],
    ['id under $not', { title: { $not: { id: { $eq: 1 } } } }, 'id', 'title'],
    [
      'documentId under a scalar attribute of a relation target',
      { createdBy: { firstname: { documentId: { $eq: 'x' } } } },
      'documentId',
      'createdBy.firstname',
    ],
  ])('validation throws on %s', async (_, filters, key, path) => {
    const error = await validators.defaultValidateFilters(ctx, filters).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ details: { key, path } });
  });

  test.each([
    ['an operator', { title: { $eq: 'x' } }],
    ['$not over an operator', { title: { $not: { $eq: 'x' } } }],
    ['a scalar attribute of a relation target', { createdBy: { firstname: { $eq: 'x' } } }],
    ['id at the root', { id: { $eq: 1 } }],
    ['documentId at the root', { documentId: { $in: ['a', 'b'] } }],
    ['id of a relation', { createdBy: { id: 1 } }],
    ['documentId of a relation', { createdBy: { documentId: { $eq: 'x' } } }],
    ['id and documentId in a $or list', { $or: [{ id: 1 }, { documentId: 'x' }] }],
    ['documentId under $not', { $not: { documentId: { $eq: 'x' } } }],
  ])('validation accepts %s', async (_, filters) => {
    await expect(validators.defaultValidateFilters(ctx, filters)).resolves.toEqual(filters);
  });

  test.each([
    ['the same attribute', { title: { title: { $eq: 'x' } } }, {}],
    ['a relation', { title: { createdBy: { firstname: { $eq: 'x' } } } }, {}],
    [
      'an attribute of a relation target',
      { createdBy: { firstname: { lastname: { $eq: 'x' } } } },
      { createdBy: {} },
    ],
    ['an operator', { title: { $not: { $eq: 'x' } } }, { title: { $not: { $eq: 'x' } } }],
    ['id', { title: { id: { $eq: 1 } } }, {}],
    ['documentId under $not', { title: { $not: { documentId: { $eq: 'x' } } } }, { title: {} }],
    ['documentId at the root', { documentId: { $in: ['a'] } }, { documentId: { $in: ['a'] } }],
    [
      'documentId of a relation',
      { createdBy: { documentId: { $eq: 'x' } } },
      { createdBy: { documentId: { $eq: 'x' } } },
    ],
  ])('sanitization of %s', async (_, filters, expected) => {
    await expect(sanitizers.defaultSanitizeFilters(ctx, filters)).resolves.toEqual(expected);
  });
});
