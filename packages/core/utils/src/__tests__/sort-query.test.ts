import { hasSort } from '../sort-query';

describe('hasSort', () => {
  it('treats a nearest-neighbour sort on a vector attribute as a sort', () => {
    expect(hasSort({ embedding: { $nearest: [1, 0, 0] } })).toBe(true);
    expect(hasSort([{ embedding: { $nearest: { vector: [1, 0], metric: 'l2' } } }])).toBe(true);
    expect(hasSort({ embedding: { $nearest: null } })).toBe(false);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['empty array', []],
    ['empty string', ''],
    ['comma-only string', ','],
    ['empty object', {}],
    ['array of empty strings', ['']],
    ['array of empty sort objects', [{}]],
    ['qs sort[] (null entry)', [null]],
    ['object sort with empty order', { title: '' }],
  ])('returns false for %s', (_label, sort) => {
    expect(hasSort(sort)).toBe(false);
  });

  it.each([
    ['string sort', 'title:asc'],
    ['array with field', ['title:asc']],
    ['object sort', { title: 'asc' }],
  ])('returns true for %s', (_label, sort) => {
    expect(hasSort(sort)).toBe(true);
  });
});
