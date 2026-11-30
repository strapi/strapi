import * as z from 'zod/v4';
import { describe, expect, test } from 'vitest';

import { paginationSchema } from '../validation/route-validators/query-params';

/**
 * The route schema parses `ctx.query.pagination` as Koa's query parser produces it:
 * every value is a string (e.g. `?pagination[page]=2` gives `{ page: '2' }`).
 */
describe('paginationSchema', () => {
  describe('accepts valid query-string pagination', () => {
    test.each([
      [
        'page and pageSize (?pagination[page]=1&pagination[pageSize]=10)',
        { page: '1', pageSize: '10' },
        { page: 1, pageSize: 10 },
      ],
      ['page alone (?pagination[page]=2)', { page: '2' }, { page: 2 }],
      ['pageSize alone (?pagination[pageSize]=25)', { pageSize: '25' }, { pageSize: 25 }],
      [
        'start and limit (?pagination[start]=20&pagination[limit]=5)',
        { start: '20', limit: '5' },
        { start: 20, limit: 5 },
      ],
      [
        'limit=-1 for no limit (?pagination[start]=0&pagination[limit]=-1)',
        { start: '0', limit: '-1' },
        { start: 0, limit: -1 },
      ],
      ['start alone (?pagination[start]=5)', { start: '5' }, { start: 5 }],
      ['limit alone (?pagination[limit]=-1)', { limit: '-1' }, { limit: -1 }],
      ['limit=0 (the runtime raises it to 1)', { limit: '0' }, { limit: 0 }],
      [
        'withCount=false (?pagination[withCount]=false)',
        { withCount: 'false' },
        { withCount: false },
      ],
      ['withCount=true', { withCount: 'true' }, { withCount: true }],
      ['withCount=t', { withCount: 't' }, { withCount: true }],
      ['withCount=1', { withCount: '1' }, { withCount: true }],
      ['withCount=f', { withCount: 'f' }, { withCount: false }],
      ['withCount=0', { withCount: '0' }, { withCount: false }],
      [
        'withCount with page pagination',
        { page: '1', pageSize: '10', withCount: 'false' },
        { page: 1, pageSize: 10, withCount: false },
      ],
      ['no pagination member', {}, {}],
    ])('%s', (_label, input, expected) => {
      const result = paginationSchema.safeParse(input);

      expect(result.error).toBeUndefined();
      expect(result.data).toEqual(expected);
    });

    test('accepts already typed values', () => {
      expect(paginationSchema.parse({ page: 2, pageSize: 10, withCount: true })).toEqual({
        page: 2,
        pageSize: 10,
        withCount: true,
      });
      expect(paginationSchema.parse({ start: 0, limit: -1, withCount: false })).toEqual({
        start: 0,
        limit: -1,
        withCount: false,
      });
    });
  });

  describe('rejects invalid pagination', () => {
    test.each([
      ['page=0', { page: '0' }],
      ['negative page', { page: '-1' }],
      ['pageSize=0', { pageSize: '0' }],
      ['negative start', { start: '-1' }],
      ['limit below -1', { limit: '-2' }],
      ['non-integer page', { page: '1.5' }],
      ['non-numeric page', { page: 'abc' }],
      ['numeric notation other than an integer', { start: '1e3' }],
      ['empty page (?pagination[page]=)', { page: '' }],
      ['empty start (?pagination[start]=)', { start: '' }],
      ['empty limit (?pagination[limit]=)', { limit: '' }],
      ['withCount outside the accepted literals', { withCount: 'yes' }],
      ['empty withCount', { withCount: '' }],
      ['withCount in another case', { withCount: 'FALSE' }],
      ['page and offset pagination together', { page: '1', start: '0' }],
      ['pageSize and limit together', { pageSize: '10', limit: '10' }],
    ])('%s', (_label, input) => {
      expect(paginationSchema.safeParse(input).success).toBe(false);
    });
  });

  // OpenAPI generation reads the output JSON schema: members stay typed and optional
  test('documents typed, optional members and limit >= -1', () => {
    const jsonSchema = z.toJSONSchema(paginationSchema, { io: 'output' });

    expect(jsonSchema).toMatchObject({
      type: 'object',
      properties: {
        withCount: { type: 'boolean' },
        page: { type: 'integer', exclusiveMinimum: 0 },
        pageSize: { type: 'integer', exclusiveMinimum: 0 },
        start: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: -1 },
      },
    });
    expect(jsonSchema.required).toBeUndefined();
  });
});
