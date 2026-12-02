import * as z from 'zod/v4';
import { describe, expect, test } from 'vitest';

import { paginationSchema } from '../validation/route-validators/query-params';

/**
 * Inputs are `pagination` objects as Strapi's query parser (qs) produces them from a query string:
 * every value is a string (e.g. `?pagination[page]=2` gives `{ page: '2' }`), and a member without
 * a value (`?pagination[page]`) is `null`.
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
      ['empty page as absent (?pagination[page]=)', { page: '' }, {}],
      ['empty pageSize as absent (?pagination[pageSize]=)', { pageSize: '' }, {}],
      ['empty start as absent (?pagination[start]=)', { start: '' }, {}],
      ['empty limit as absent (?pagination[limit]=)', { limit: '' }, {}],
      ['member without a value as absent (?pagination[start])', { start: null }, {}],
      [
        'empty member next to a set one (?pagination[page]=&pagination[pageSize]=10)',
        { page: '', pageSize: '10' },
        { pageSize: 10 },
      ],
      [
        'empty offset member next to page pagination (?pagination[page]=2&pagination[start]=)',
        { page: '2', start: '' },
        { page: 2 },
      ],
      ['container without a value as absent (?pagination)', null, {}],
      [
        'undefined offset member next to page pagination',
        { page: 2, start: undefined },
        { page: 2 },
      ],
      [
        'undefined page member next to offset pagination',
        { start: '5', page: undefined },
        { start: 5 },
      ],
      ['undefined withCount', { withCount: undefined }, {}],
      ['empty container as absent (?pagination=)', '', {}],
    ])('%s', (_label, input, expected) => {
      const result = paginationSchema.safeParse(input);

      expect(result.error).toBeUndefined();
      // toStrictEqual: an empty member must leave no key, not an undefined one
      expect(result.data).toStrictEqual(expected);
    });

    test('leaves the key of an empty member out of the output', () => {
      const data = paginationSchema.parse({ page: '2', start: '' });

      expect(Object.hasOwn(data, 'start')).toBe(false);
    });

    test('accepts already typed values', () => {
      expect(paginationSchema.parse({ page: 2, pageSize: 10, withCount: true })).toStrictEqual({
        page: 2,
        pageSize: 10,
        withCount: true,
      });
      expect(paginationSchema.parse({ start: 0, limit: -1, withCount: false })).toStrictEqual({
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
      ['withCount outside the accepted literals', { withCount: 'yes' }],
      ['empty withCount', { withCount: '' }],
      ['withCount in another case', { withCount: 'FALSE' }],
      ['page and offset pagination together', { page: '1', start: '0' }],
      ['pageSize and limit together', { pageSize: '10', limit: '10' }],
      ['page and limit together', { page: '1', limit: '10' }],
      ['pageSize and start together', { pageSize: '10', start: '0' }],
    ])('%s', (_label, input) => {
      expect(paginationSchema.safeParse(input).success).toBe(false);
    });
  });

  // OpenAPI generation reads the output JSON schema: members stay typed and optional
  test('documents typed, optional members and limit >= -1', () => {
    expect(z.toJSONSchema(paginationSchema, { io: 'output' })).toMatchInlineSnapshot(`
      {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "additionalProperties": false,
        "description": "Pagination parameters",
        "properties": {
          "limit": {
            "description": "Maximum number of entries to return. -1 returns every entry, or api.rest.maxLimit entries when it is set",
            "maximum": 9007199254740991,
            "minimum": -1,
            "type": "integer",
          },
          "page": {
            "description": "Page number (1-based)",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "type": "integer",
          },
          "pageSize": {
            "description": "Number of entries per page",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "type": "integer",
          },
          "start": {
            "description": "Number of entries to skip",
            "maximum": 9007199254740991,
            "minimum": 0,
            "type": "integer",
          },
          "withCount": {
            "description": "Include total count in response",
            "type": "boolean",
          },
        },
        "type": "object",
      }
    `);
  });
});
