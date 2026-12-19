import { createJsonArrayByteLengthCounter } from '../pull';

const items: unknown[] = [
  { type: 'api::article.article', id: 1, data: { title: 'Hello' } },
  {
    kind: 'relation.basic',
    left: { type: 'api::a.a', ref: 1 },
    right: { type: 'api::b.b', ref: 2 },
  },
  'plain string with "quotes", a \\ backslash and a\nnewline',
  'Привіт, світ! 👋 emoji and Cyrillic take more than one byte',
  42,
  null,
  undefined,
  [1, [2, [3]]],
  { nested: { deep: { array: [{ a: 1 }, { b: 'двa' }] } } },
];

describe('createJsonArrayByteLengthCounter', () => {
  test('starts at the byte length of an empty array', () => {
    expect(createJsonArrayByteLengthCounter().byteLength).toBe(
      Buffer.byteLength(JSON.stringify([]))
    );
  });

  test('matches Buffer.byteLength(JSON.stringify(batch)) after every added item', () => {
    const counter = createJsonArrayByteLengthCounter();
    const batch: unknown[] = [];

    for (const item of items) {
      batch.push(item);
      counter.add(item);
      expect(counter.byteLength).toBe(Buffer.byteLength(JSON.stringify(batch)));
    }
  });

  test('matches again after reset', () => {
    const counter = createJsonArrayByteLengthCounter();
    items.forEach((item) => counter.add(item));

    counter.reset();
    expect(counter.byteLength).toBe(Buffer.byteLength(JSON.stringify([])));

    counter.add(items[0]);
    expect(counter.byteLength).toBe(Buffer.byteLength(JSON.stringify([items[0]])));
  });

  test('serializes each item once, so filling a batch is linear in its size', () => {
    const counter = createJsonArrayByteLengthCounter();
    const spy = jest.spyOn(JSON, 'stringify');

    for (let i = 0; i < 1000; i += 1) {
      counter.add({ id: i, data: { title: `row ${i}` } });
    }

    expect(spy).toHaveBeenCalledTimes(1000);
    spy.mockRestore();
  });
});
