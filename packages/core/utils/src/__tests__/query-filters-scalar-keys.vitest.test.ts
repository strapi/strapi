import { omit } from 'lodash';
import { describe, test, expect, vi } from 'vitest';

import { ValidationError } from '../errors';
import { sanitizers } from '../sanitize';
import { traverseQueryFilters } from '../traverse';
import type { Model } from '../types';
import { validators } from '../validate';
import { adminUserModel, articleModel, getModel } from './test-fixtures';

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
    ['an attribute in a list', { title: [{ title: { $eq: 'x' } }] }, 'title', 'title'],
    ['a key of Object.prototype', { title: { constructor: { $eq: 'x' } } }, 'constructor', 'title'],
    ['an attribute in an object operand', { title: { $eq: { title: 'x' } } }, '$eq', 'title'],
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
    ['a list of values', { title: ['a', 'b'] }],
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
    ['an attribute in a list', { title: ['a', { title: { $eq: 'x' } }] }, { title: ['a'] }],
    ['an attribute in an object operand', { title: { $eq: { title: 'x' } } }, { title: {} }],
    ['documentId in an object operand', { title: { $eq: { documentId: 'x' } } }, { title: {} }],
    ['id in an object operand', { title: { $ne: { id: 1 } } }, { title: {} }],
    [
      'a list of dates',
      { title: [new Date('2022-03-17T15:06:57.878Z')] },
      { title: [new Date('2022-03-17T15:06:57.878Z')] },
    ],
    [
      '$in over dates',
      { title: { $in: [new Date('2022-03-17T15:06:57.878Z')] } },
      { title: { $in: [new Date('2022-03-17T15:06:57.878Z')] } },
    ],
    [
      'a key in an object operand',
      { title: { $eq: { foo: 'x' } } },
      { title: { $eq: { foo: 'x' } } },
    ],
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

  test('sanitization of a password attribute in an object operand', async () => {
    const userCtx = { schema: adminUserModel, getModel };

    await expect(
      sanitizers.defaultSanitizeFilters(userCtx, { firstname: { $eq: { password: 'x' } } })
    ).resolves.toEqual({ firstname: {} });
  });
});

describe('filters - keys under a scalar attribute of a component', () => {
  const seoComponent = {
    uid: 'default.seo',
    modelType: 'component',
    attributes: { metaTitle: { type: 'string' } },
  } satisfies Model;

  const pageModel = {
    uid: 'api::page.page',
    modelType: 'contentType',
    kind: 'collectionType',
    attributes: {
      title: { type: 'string' },
      seo: { type: 'component', component: 'default.seo', repeatable: false },
    },
  } satisfies Model;

  const models: Record<string, Model> = { [seoComponent.uid]: seoComponent };
  const ctx = { schema: pageModel, getModel: (uid: string) => models[uid] };

  test('validation throws on an attribute of the component', async () => {
    const error = await validators
      .defaultValidateFilters(ctx, { seo: { metaTitle: { metaTitle: { $eq: 'x' } } } })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ details: { key: 'metaTitle', path: 'seo.metaTitle' } });
  });

  test('validation accepts an operator', async () => {
    const filters = { seo: { metaTitle: { $eq: 'x' } } };

    await expect(validators.defaultValidateFilters(ctx, filters)).resolves.toEqual(filters);
  });

  test('sanitization of an attribute of the component', async () => {
    await expect(
      sanitizers.defaultSanitizeFilters(ctx, { seo: { metaTitle: { metaTitle: { $eq: 'x' } } } })
    ).resolves.toEqual({ seo: {} });
  });
});

/**
 * The value of `id` or `documentId` in filters is a value or a map of operators too.
 */
describe('filters - keys under id or documentId', () => {
  const ctx = {
    schema: { ...articleModel, attributes: omit(articleModel.attributes, 'id') },
    getModel,
  };

  test.each([
    ['an attribute under id', { id: { title: { $eq: 'x' } } }, 'title', null],
    ['an attribute under documentId', { documentId: { title: { $eq: 'x' } } }, 'title', null],
    ['id under id', { id: { id: { $eq: 1 } } }, 'id', null],
    ['documentId under id', { id: { documentId: { $eq: 'x' } } }, 'documentId', null],
    [
      'an attribute under $not of documentId',
      { documentId: { $not: { title: { $eq: 'x' } } } },
      'title',
      null,
    ],
    [
      'an attribute under the documentId of a relation',
      { createdBy: { documentId: { firstname: { $eq: 'x' } } } },
      'firstname',
      'createdBy',
    ],
  ])('validation throws on %s', async (_, filters, key, path) => {
    const error = await validators.defaultValidateFilters(ctx, filters).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ details: { key, path } });
  });

  test.each([
    ['id', { id: { $eq: 1 } }],
    ['$in on id', { id: { $in: [1, 2] } }],
    ['$not on documentId', { documentId: { $not: { $eq: 'x' } } }],
    ['$null on id', { id: { $null: true } }],
    ['documentId of a relation', { createdBy: { documentId: { $in: ['a'] } } }],
    ['id and documentId in $and', { $and: [{ id: { $eq: 1 } }, { documentId: { $ne: 'x' } }] }],
    ['id under $not', { $not: { id: 1 } }],
  ])('validation accepts %s', async (_, filters) => {
    await expect(validators.defaultValidateFilters(ctx, filters)).resolves.toEqual(filters);
  });

  test.each([
    ['an attribute under id', { id: { title: { $eq: 'x' } } }, {}],
    ['id under documentId', { documentId: { id: { $eq: 1 } } }, {}],
    ['$in on id', { id: { $in: [1, 2] } }, { id: { $in: [1, 2] } }],
    [
      '$not on documentId',
      { documentId: { $not: { $eq: 'x' } } },
      { documentId: { $not: { $eq: 'x' } } },
    ],
    ['$null on id', { id: { $null: true } }, { id: { $null: true } }],
  ])('sanitization of %s', async (_, filters, expected) => {
    await expect(sanitizers.defaultSanitizeFilters(ctx, filters)).resolves.toEqual(expected);
  });
});
