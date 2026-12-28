import { describe, test, expect, vi, beforeEach } from 'vitest';
import type { Schema } from '@strapi/types';
import entityValidator from '..';

/**
 * A `unique` field inside a repeatable component or a dynamic zone is first checked against the
 * other items of the same entry, then against the database. The in-entry check reads the
 * submitted data, which can hold `null` items, items that are not objects or blocks without the
 * nested list. Such data must end in a validation result. An error inside the async unique test
 * or an item builder is not caught by yup and would leave the validation pending forever: it must
 * be rethrown as is, so the request fails with a 500.
 */

type Outcome =
  | { status: 'fulfilled'; value: unknown }
  | { status: 'rejected'; reason: any }
  | { status: 'pending' };

/**
 * Turns a validation that never settles into an assertion failure. The database is mocked and
 * answers at once, so a validation still pending after this delay will never settle.
 */
const settle = (promise: Promise<unknown>): Promise<Outcome> =>
  Promise.race([
    promise.then(
      (value): Outcome => ({ status: 'fulfilled', value }),
      (reason): Outcome => ({ status: 'rejected', reason })
    ),
    new Promise<Outcome>((resolve) => {
      setTimeout(() => resolve({ status: 'pending' }), 200);
    }),
  ]);

const validationErrors = (outcome: Outcome) => {
  expect(outcome.status).toBe('rejected');
  const { reason } = outcome as { reason: any };
  expect(reason.name).toBe('ValidationError');

  return reason.details.errors.map(({ path, message }: { path: string[]; message: string }) => ({
    path,
    message,
  }));
};

describe('Entity validator - unique field in a repeatable component or a dynamic zone', () => {
  const item: Schema.Component = {
    modelType: 'component',
    uid: 'cis.item',
    category: 'cis',
    modelName: 'item',
    globalId: 'ComponentCisItem',
    info: { displayName: 'item' },
    options: {},
    attributes: {
      label: { type: 'string' },
      code: { type: 'string', unique: true },
    },
  };

  const wrap: Schema.Component = {
    modelType: 'component',
    uid: 'cis.wrap',
    category: 'cis',
    modelName: 'wrap',
    globalId: 'ComponentCisWrap',
    info: { displayName: 'wrap' },
    options: {},
    attributes: {
      name: { type: 'string' },
      inner: { type: 'component', component: 'cis.item', repeatable: true },
    },
  };

  const contentType: Schema.ContentType = {
    modelType: 'contentType',
    uid: 'api::nest.nest',
    kind: 'collectionType',
    modelName: 'nest',
    globalId: 'Nest',
    info: { displayName: 'Nest', singularName: 'nest', pluralName: 'nests' },
    options: { draftAndPublish: false },
    attributes: {
      title: { type: 'string' },
      blocks: { type: 'component', component: 'cis.wrap', repeatable: true },
      items: { type: 'component', component: 'cis.item', repeatable: true },
      zone: { type: 'dynamiczone', components: ['cis.item'] },
    },
  };

  const models: Record<string, Schema.Schema> = {
    [item.uid]: item,
    [wrap.uid]: wrap,
    [contentType.uid]: contentType,
  };

  // No other entry stores any value, so only duplicates within the entry fail.
  const findOne = vi.fn();
  const findMany = vi.fn();

  // Builds the validator of a dynamic zone item when yup casts the data, then fails while yup
  // validates it, after the async tests of the entry ran.
  let brokenModelCalls = 0;

  beforeEach(() => {
    brokenModelCalls = 0;
    findOne.mockReset().mockResolvedValue(null);
    findMany.mockReset().mockResolvedValue([]);

    global.strapi = {
      getModel(uid: string) {
        if (uid === 'cis.broken') {
          brokenModelCalls += 1;
          if (brokenModelCalls > 1) {
            throw new Error('Broken model');
          }

          return item;
        }

        return models[uid];
      },
      components: { [item.uid]: item, [wrap.uid]: wrap },
      db: { query: () => ({ findOne, findMany }) },
    } as any;
  });

  const create = (data: Record<string, unknown>, { isDraft = false } = {}) =>
    settle(entityValidator.validateEntityCreation(contentType, data as any, { isDraft }));

  const update = (data: Record<string, unknown>) =>
    settle(
      entityValidator.validateEntityUpdate(contentType, data as any, { isDraft: false }, { id: 1 })
    );

  describe('Repeatable component', () => {
    test('Rejects a null item next to an item with a unique value', async () => {
      const outcome = await create({ items: [null, { label: 'q', code: 'X' }] });

      expect(validationErrors(outcome)).toEqual([
        {
          path: ['items', '0'],
          message: 'items[0] must be a `object` type, but the final value was: `null`.',
        },
      ]);
    });

    test('Rejects a null item alone', async () => {
      const outcome = await create({ items: [null] });

      expect(validationErrors(outcome)).toEqual([
        {
          path: ['items', '0'],
          message: 'items[0] must be a `object` type, but the final value was: `null`.',
        },
      ]);
    });

    test('Rejects a null item in a draft', async () => {
      const outcome = await create({ items: [null, { code: 'X' }] }, { isDraft: true });

      expect(validationErrors(outcome)).toEqual([
        {
          path: ['items', '0'],
          message: 'items[0] must be a `object` type, but the final value was: `null`.',
        },
      ]);
    });

    test.each([
      ['a string', 'str'],
      ['a number', 1],
      ['a JSON string', '{"code":"X"}'],
      ['a list', [{ code: 'X' }]],
    ])('Rejects an item that is %s without casting it', async (_, value) => {
      const outcome = await create({ items: [value, { code: 'Y' }] });

      expect(validationErrors(outcome)).toEqual([
        { path: ['items', '0'], message: 'items[0] must be an object' },
      ]);
    });

    test('Rejects duplicate unique values', async () => {
      const outcome = await create({ items: [{ code: 'X' }, { code: 'X' }] });

      expect(validationErrors(outcome)).toEqual([
        { path: ['items', '0', 'code'], message: 'This attribute must be unique' },
        { path: ['items', '1', 'code'], message: 'This attribute must be unique' },
      ]);
    });
  });

  describe('Unexpected error during the validation', () => {
    test('Rethrows the error when the lookup of a component value fails', async () => {
      const error = new Error('Connection lost');
      findOne.mockRejectedValue(error);

      const outcome = await create({ items: [{ code: 'X' }] });

      expect(outcome).toEqual({ status: 'rejected', reason: error });
    });

    test('Rethrows the error when the lookup of a dynamic zone value fails', async () => {
      const error = new Error('Connection lost');
      findMany.mockRejectedValue(error);

      const outcome = await create({ zone: [{ __component: 'cis.item', code: 'X' }] });

      expect(outcome).toEqual({ status: 'rejected', reason: error });
    });

    test('Rethrows the error when the validator of a dynamic zone item cannot be built', async () => {
      const outcome = await create({ zone: [{ __component: 'cis.broken' }] });

      expect(outcome).toEqual({ status: 'rejected', reason: new Error('Broken model') });
    });
  });

  describe('Dynamic zone', () => {
    test('Rejects a null item next to an item with a unique value', async () => {
      const outcome = await create({ zone: [null, { __component: 'cis.item', code: 'X' }] });

      expect(validationErrors(outcome)).toEqual([
        {
          path: ['zone', '0'],
          message: 'zone[0] must be a `object` type, but the final value was: `null`.',
        },
      ]);
    });

    test('Rejects a null item alone', async () => {
      const outcome = await create({ zone: [null] });

      expect(validationErrors(outcome)).toEqual([
        {
          path: ['zone', '0'],
          message: 'zone[0] must be a `object` type, but the final value was: `null`.',
        },
      ]);
    });

    test.each([
      ['a string', 'str'],
      ['a number', 1],
      ['a JSON string', '{"__component":"cis.item","code":"X"}'],
      ['a list', [{ __component: 'cis.item', code: 'X' }]],
    ])('Rejects an item that is %s without casting it', async (_, value) => {
      const outcome = await create({ zone: [value, { __component: 'cis.item', code: 'Y' }] });

      expect(validationErrors(outcome)).toEqual([
        { path: ['zone', '0'], message: 'zone[0] must be an object' },
      ]);
    });

    test('Rejects duplicate unique values', async () => {
      const outcome = await create({
        zone: [
          { __component: 'cis.item', code: 'X' },
          { __component: 'cis.item', code: 'X' },
        ],
      });

      expect(validationErrors(outcome)).toEqual([
        { path: ['zone', '0', 'code'], message: 'This attribute must be unique' },
        { path: ['zone', '1', 'code'], message: 'This attribute must be unique' },
      ]);
    });
  });

  describe('Nested repeatable component', () => {
    test('Accepts a block without the nested list next to a block with a unique value', async () => {
      const outcome = await create({
        blocks: [{ name: 'a' }, { name: 'b', inner: [{ code: 'X' }] }],
      });

      // On creation, a repeatable component that is not sent defaults to an empty list.
      expect(outcome).toEqual({
        status: 'fulfilled',
        value: {
          blocks: [
            { name: 'a', inner: [] },
            { name: 'b', inner: [{ code: 'X' }] },
          ],
          items: [],
          zone: [],
        },
      });
    });

    test('Accepts a block kept by id alone next to a block with a unique value on update', async () => {
      const data = { blocks: [{ id: 1 }, { name: 'b', inner: [{ code: 'X' }] }] };

      expect(await update(data)).toEqual({ status: 'fulfilled', value: data });
    });

    test('Rejects a null nested item next to a nested item with a unique value', async () => {
      const outcome = await create({ blocks: [{ inner: [null, { code: 'X' }] }] });

      expect(validationErrors(outcome)).toEqual([
        {
          path: ['blocks', '0', 'inner', '0'],
          message: 'blocks[0].inner[0] must be a `object` type, but the final value was: `null`.',
        },
      ]);
    });

    test('Rejects a nested repeatable component sent as an object', async () => {
      const outcome = await create({
        blocks: [{ inner: { code: 'X' } }, { inner: [{ code: 'X' }] }],
      });

      expect(validationErrors(outcome)).toContainEqual({
        path: ['blocks', '0', 'inner'],
        message: expect.stringContaining('blocks[0].inner must be a `array` type'),
      });
    });

    test('Rejects duplicate unique values within one block', async () => {
      const outcome = await create({ blocks: [{ inner: [{ code: 'Z' }, { code: 'Z' }] }] });

      expect(validationErrors(outcome)).toEqual([
        { path: ['blocks', '0', 'inner', '0', 'code'], message: 'This attribute must be unique' },
        { path: ['blocks', '0', 'inner', '1', 'code'], message: 'This attribute must be unique' },
      ]);
    });

    test('Rejects duplicate unique values across blocks', async () => {
      const outcome = await create({
        blocks: [{ inner: [{ code: 'Z' }] }, { name: 'b' }, { inner: [{ code: 'Z' }] }],
      });

      expect(validationErrors(outcome)).toEqual([
        { path: ['blocks', '0', 'inner', '0', 'code'], message: 'This attribute must be unique' },
        { path: ['blocks', '2', 'inner', '0', 'code'], message: 'This attribute must be unique' },
      ]);
    });
  });
});
