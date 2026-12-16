// Test an API with all the possible filed types and simple filtering (no deep filtering, no relations)
import path from 'node:path';
import { format } from 'node:util';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../helpers';
import { createFixtures, sanitizeFixtures, scaffoldFixtures, type Fixture } from './utils/fixtures';
import { asRq, type Rq, type RqResponse } from './utils/rq';

const PRODUCT_UID: UID.ContentType = 'api::product.product';
const TAG_UID: UID.ContentType = 'api::tag.tag';

let ctx: TestApp;
let rq: Rq;
const data: { product: Fixture[] } = { product: [] };

// complete list of existing fields and tests
const product: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    description: {
      type: 'text',
    },
    price: {
      type: 'float',
    },
    decimal_field: {
      type: 'decimal',
    },
    rank: {
      type: 'integer',
    },
    big_rank: {
      type: 'biginteger',
    },
    isChecked: {
      type: 'boolean',
    },
  },
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
};

const productFixtures = [
  {
    name: 'Product 1',
    description: 'Product description',
    price: 10.99,
    decimal_field: 42.43,
    rank: 42,
    big_rank: '345678912983',
    isChecked: true,
  },
  {
    name: 'Product 2',
    description: 'Product description 2',
    price: 28.31,
    decimal_field: 91.22,
    rank: 82,
    big_rank: '926371623421',
    isChecked: false,
  },
  {
    name: 'Product 3',
    description: 'Product description 3',
    price: 28.31,
    decimal_field: 12.22,
    rank: 91,
    big_rank: '926372323421',
    isChecked: true,
  },
  {
    name: 'Product 4',
    description: 'Product description 4',
    price: null,
    decimal_field: 12.22,
    rank: 99,
    big_rank: '999999999999',
    isChecked: false,
  },
  {
    name: 'Продукт 5, Product 5',
    description: 'Опис на продукт 5',
    price: null,
    decimal_field: 142.43,
    rank: 142,
    big_rank: 345678912983,
    isChecked: true,
  },
];

// Dedicated content type for LIKE-metacharacter escaping tests. Kept separate
// from `product` so its fixtures don't affect the count-based product assertions.
const tag: ContentTypeDefinition = {
  attributes: {
    slug: {
      type: 'string',
    },
  },
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
};

const tagFixtures = [
  { slug: 'a_c' },
  { slug: 'abc' },
  { slug: 'axc' },
  { slug: '50%' },
  { slug: '5000' },
  { slug: '100% pure' },
  { slug: '1000 pure' },
  // Literal endsWith('100%') — needed so $endsWith:'100%' is discriminative vs decoy `1000 pure`
  // (without escaping, LIKE '%100%' matches both `100% pure` and `1000 pure`).
  { slug: 'rate100%' },
  { slug: 'Cutting\\' },
  { slug: 'Cutting-tool' },
];

describe('Filtering API', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'filtering',
      scaffold(app) {
        scaffoldFixtures(app);
        scaffoldServerScript(app, path.join(__dirname, 'server/filtering.js'));
        scaffoldContentType(app, product);
        scaffoldContentType(app, tag);
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });

    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    const products = await createFixtures(ctx.server, PRODUCT_UID, productFixtures);
    await createFixtures(ctx.server, TAG_UID, tagFixtures);

    data.product = await sanitizeFixtures(ctx.server, PRODUCT_UID, products);
  });

  afterAll(stopAllServers);

  describe('Basic filters', () => {
    describe('Filter $and', () => {
      test('Should return an array with matching entities', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $and: [
                {
                  name: 'Product 1',
                },
                {
                  rank: 42,
                },
              ],
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should return an empty array when no match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $and: [
                {
                  name: 'Product 1',
                },
                {
                  rank: 43,
                },
              ],
            },
          },
        });

        expect(res.body.data).toEqual([]);
      });
    });

    describe('Fitler $or', () => {
      test('Should return an array with matching entities', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $or: [
                {
                  name: 'Product 1',
                },
                {
                  rank: 82,
                },
              ],
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0], data.product[1]]));
      });

      test('Should return an empty array when no match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $or: [
                {
                  name: 'Product 99',
                },
                {
                  rank: 43,
                },
              ],
            },
          },
        });

        expect(res.body.data).toEqual([]);
      });
    });

    describe('Filter $not', () => {
      test('Should return an array with matching entities', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $not: {
                name: 'Product 1',
              },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining(data.product.slice(1)));
      });
    });

    describe('Filter equals', () => {
      test('Should be the default filter', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: 'Product 1',
            },
          },
        });

        expect(res.body.data.length).toBe(1);
        expect(res.body.data[0]).toMatchObject(data.product[0]);
      });

      test('Should be usable with equal suffix', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $eq: 'Product 1',
              },
            },
          },
        });

        expect(res.body.data.length).toBe(1);
        expect(res.body.data[0]).toMatchObject(data.product[0]);
      });

      test('Should return an empty array when no match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $eq: 'Product non existant',
              },
            },
          },
        });

        expect(res.body.data).toEqual([]);
      });
    });
    describe('Filter equals with case insensitive', () => {
      test('Should be usable with eqi suffix', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $eqi: 'PRODuct 1',
              },
            },
          },
        });

        expect(res.body.data.length).toBe(1);
        expect(res.body.data[0]).toMatchObject(data.product[0]);
      });

      test('Should return an empty array when no match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $eqi: 'Product non existant',
              },
            },
          },
        });

        expect(res.body.data).toEqual([]);
      });
    });

    describe('Filter not equals', () => {
      test('Should return an array with matching entities', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $ne: 'Non existent product ',
              },
            },
          },
        });

        expect(res.body.data).toEqual(
          expect.arrayContaining(data.product.map((o) => expect.objectContaining(o)))
        );
      });

      test('Should return an empty array when no match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $ne: 'Product 1',
              },
            },
          },
        });

        expect(res.body.data).toEqual(expect.not.arrayContaining([data.product[0]]));
      });
    });

    describe('Filter null', () => {
      test.each([
        [{ $null: true }],
        [{ $null: 'true' }],
        [{ $null: '1' }],
        [{ $null: 't' }],
        [{ $null: 'TRUE' }],
        [{ $null: 'T' }],
        [{ $notNull: false }],
        [{ $notNull: 'false' }],
        [{ $notNull: '0' }],
        [{ $notNull: 'f' }],
        [{ $notNull: 'FALSE' }],
        [{ $notNull: 'F' }],
      ])('Should return only matching items (%s)', async (priceFilter) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: priceFilter,
            },
          },
        });

        const matching = data.product.filter((x) => x.price === null);

        res.body.data.sort((a: Fixture, b: Fixture) => (a.id > b.id ? 1 : -1));
        expect(res.body.data.length).toBe(matching.length);
        expect(res.body.data).toEqual(expect.arrayContaining(matching));
      });

      test.each([
        [{ $notNull: true }],
        [{ $notNull: 'true' }],
        [{ $notNull: '1' }],
        [{ $notNull: 't' }],
        [{ $notNull: 'TRUE' }],
        [{ $notNull: 'T' }],
        [{ $null: false }],
        [{ $null: 'false' }],
        [{ $null: '0' }],
        [{ $null: 'f' }],
        [{ $null: 'FALSE' }],
        [{ $null: 'F' }],
      ])('Should return three matches (%s)', async (priceFilter) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: priceFilter,
            },
          },
        });

        expect(res.body.data.length).toBe(3);
      });

      // A bare operator is parsed as `null` (`strictNullHandling`) and keeps the loose reading: false.
      test.each([
        ['$null', (product: Fixture) => product.price !== null],
        ['$notNull', (product: Fixture) => product.price === null],
      ])('Should read a bare %s operand as false', async (operator, isMatching) => {
        const res = await rq({
          method: 'GET',
          url: `/products?filters[price][${operator}]`,
        });

        const matching = data.product.filter(isMatching);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.length).toBe(matching.length);
        expect(res.body.data).toEqual(expect.arrayContaining(matching));
      });

      test.each(
        [
          [{ $null: 'no' }],
          [{ $null: 'yes' }],
          [{ $null: 'anything' }],
          [{ $null: '' }],
          [{ $null: ['anything'] }],
          [{ $null: { anything: 'anything' } }],
          [{ $notNull: 'no' }],
          [{ $notNull: 'anything' }],
          [{ $notNull: '' }],
          [{ $notNull: ['anything'] }],
          [{ $notNull: { anything: 'anything' } }],
        ].map(([priceFilter]) => [format('%s', priceFilter), priceFilter] as const)
      )('Should reject an unrecognised operand with a 400 (%s)', async (_, priceFilter) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: priceFilter,
            },
          },
        });

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toMatchObject({ status: 400, name: 'ValidationError' });
      });
    });

    describe('Filter contains insensitive', () => {
      test('Should match with insensitive case', async () => {
        const res1 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $containsi: 'product',
              },
            },
          },
        });

        expect(res1.body.data).toEqual(
          expect.arrayContaining(data.product.map((o) => expect.objectContaining(o)))
        );

        const res2 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $containsi: 'PrOdUct',
              },
            },
          },
        });

        expect(res1.body.data).toEqual(res2.body.data);
      });

      test('Should return an empty array on no insensitive case match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $containsi: 'production',
              },
            },
          },
        });

        expect(res.body.data).toEqual([]);

        const res2 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $containsi: 'ProdUctIon',
              },
            },
          },
        });

        expect(res2.body.data).toEqual(res.body.data);
      });
    });

    describe('Scalar filter maps ($contains / $containsi)', () => {
      test('content-API sanitize.query strips invalid keys next to operators under scalar fields', async () => {
        const sanitized = await runInServer<{ filters: unknown }>(
          ctx.server,
          'filtering',
          'sanitizeQuery',
          {
            uid: PRODUCT_UID,
            query: {
              filters: {
                name: {
                  $containsi: 'oduct',
                  __invalidNestedFilterKey: 'should-be-removed',
                },
              },
            },
          }
        );

        expect(sanitized.filters).toEqual({ name: { $containsi: 'oduct' } });
      });

      test('GET with filters[name][$containsi] matches (qs.stringify bracket keys, curl-equivalent)', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            'filters[name][$containsi]': 'oduct',
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.data.length).toBeGreaterThanOrEqual(1);
        expect(res.body.data).toEqual(
          expect.arrayContaining(data.product.map((o) => expect.objectContaining(o)))
        );
      });
    });

    describe('Filter not contains insensitive', () => {
      test('Should return an array of entities on match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $notContainsi: 'production',
              },
            },
          },
        });

        expect(res.body.data).toEqual(
          expect.arrayContaining(data.product.map((o) => expect.objectContaining(o)))
        );

        const res2 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: { $notContainsi: 'ProdUctIon' },
            },
          },
        });

        expect(res2.body.data).toEqual(res.body.data);
      });

      test('Should return an empty array when no match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: { $notContainsi: 'product' },
            },
          },
        });

        expect(res.body.data).toEqual([]);

        const res2 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: { $notContainsi: 'ProDuCt' },
            },
          },
        });

        expect(res2.body.data).toEqual(res.body.data);
      });
    });

    // Regression tests for GitHub issue #26468: LIKE metacharacters (%, _, \) in a
    // user-supplied value must be matched literally, and no value may produce an
    // unhandled 500 (a trailing backslash previously crashed on PostgreSQL).
    describe('LIKE metacharacter escaping', () => {
      const filterTags = (slugFilter: Record<string, unknown>) =>
        rq({
          method: 'GET',
          url: '/tags',
          qs: { filters: { slug: slugFilter }, pagination: { pageSize: 100 } },
        });

      const tagSlugs = (res: RqResponse) =>
        res.body.data.map((row: { slug: string }) => row.slug).sort();

      test('$eqi treats _ as a literal, not a single-character wildcard', async () => {
        const res = await filterTags({ $eqi: 'a_c' });

        expect(res.statusCode).toBe(200);
        expect(tagSlugs(res)).toEqual(['a_c']);
      });

      test('$eqi treats % as a literal, not a wildcard', async () => {
        const res = await filterTags({ $eqi: '50%' });

        expect(res.statusCode).toBe(200);
        expect(tagSlugs(res)).toEqual(['50%']);
      });

      test('$eqi stays case-insensitive equality', async () => {
        const res = await filterTags({ $eqi: 'ABC' });

        expect(res.statusCode).toBe(200);
        expect(tagSlugs(res)).toEqual(['abc']);
      });

      test('$eqi with a trailing backslash does not 500', async () => {
        const res = await filterTags({ $eqi: 'Cutting\\' });

        expect(res.statusCode).toBe(200);
        expect(tagSlugs(res)).toEqual(['Cutting\\']);
      });

      test('$nei excludes only the literal case-insensitive match (not LIKE wildcards)', async () => {
        const res = await filterTags({ $nei: 'a_c' });

        expect(res.statusCode).toBe(200);
        expect(tagSlugs(res)).not.toContain('a_c');
        // Without equality rewrite, LIKE wildcards would also drop abc/axc
        expect(tagSlugs(res)).toEqual(expect.arrayContaining(['abc', 'axc', '50%', 'rate100%']));
      });

      test('$containsi escapes % so it matches the literal substring', async () => {
        const res = await filterTags({ $containsi: '100%' });

        expect(res.statusCode).toBe(200);
        // Matches `100% pure` and `rate100%`; must NOT match decoy `1000 pure`
        expect(tagSlugs(res)).toEqual(['100% pure', 'rate100%']);
      });

      test('$startsWith escapes % so it matches literally', async () => {
        const res = await filterTags({ $startsWith: '50%' });

        expect(res.statusCode).toBe(200);
        expect(tagSlugs(res)).toEqual(['50%']);
      });

      // Exact #26468 repro: endsWith = 100% must not behave like contains
      test('$endsWith escapes % so it matches values that literally end with 100%', async () => {
        const res = await filterTags({ $endsWith: '100%' });

        expect(res.statusCode).toBe(200);
        expect(tagSlugs(res)).toEqual(['rate100%']);
      });

      test('$contains treats _ as a literal, not a single-character wildcard', async () => {
        const res = await filterTags({ $contains: 'a_c' });

        expect(res.statusCode).toBe(200);
        // Without escaping, LIKE %a_c% would also match abc / axc
        expect(tagSlugs(res)).toEqual(['a_c']);
      });

      test('$contains with a trailing backslash does not 500 and matches literally', async () => {
        const res = await filterTags({ $contains: 'Cutting\\' });

        expect(res.statusCode).toBe(200);
        expect(tagSlugs(res)).toEqual(['Cutting\\']);
      });
    });

    // FIXME: Not working on sqlite due to https://www.sqlite.org/draft/pragma.html#pragma_case_sensitive_like
    describe('Filter contains sensitive', () => {
      test.skip('Should return empty if the case does not match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $contains: 'product',
              },
            },
          },
        });

        expect(res.body.data).toEqual([]);
      });

      test('Should return the entities if the case matches', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $contains: 'Product',
              },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });
    });

    // FIXME: Not working on sqlite due to https://www.sqlite.org/draft/pragma.html#pragma_case_sensitive_like
    describe('Filter not contains sensitive', () => {
      test.skip('Should return the entities if the case does not match', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $contains: 'product',
              },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should return an empty array if the case matches', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              name: {
                $notContains: 'Product',
              },
            },
          },
        });

        expect(res.body.data).toEqual([]);
      });
    });

    describe('Filter in', () => {
      test('Should return the Product with a single value', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $in: 42 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should return the Product with an array of values', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $in: [42, 12] },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should return a, empty array if no values are matching', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $in: [43, 12] },
            },
          },
        });

        expect(res.body.data).toEqual([]);
      });
    });

    describe('Filter not in', () => {
      test('Should return an array without the values matching when a single value is provided', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $notIn: 42 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.not.arrayContaining([data.product[0]]));
      });

      test('Should return an array without the values matching when an array of values is provided', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $notIn: [42, 12] },
            },
          },
        });

        expect(res.body.data).toEqual(expect.not.arrayContaining([data.product[0]]));
      });

      test('Should return an array with values that do not match the filter', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $notIn: [43, 12] },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });
    });

    describe('Filter greater than', () => {
      test('Should match values only greater than', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $gt: 42 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.not.arrayContaining([data.product[0]]));

        const res2 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $gt: 40 },
            },
          },
        });

        expect(res2.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with integers', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $gt: 40 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with float', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: { $gt: 9.3 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with decimal', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              decimal_field: { $gt: 1.23 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with bigintegers', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              big_rank: { $gt: 34567891298 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });
    });

    describe('Filter greater than or equal', () => {
      test('Should work correclty on equal values', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $gte: 42 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));

        const res2 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $gte: 43 },
            },
          },
        });

        expect(res2.body.data).toEqual(expect.not.arrayContaining([data.product[0]]));
      });

      test('Should work with integers', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $gte: 40 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with float', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: { $gte: 10.99 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with decimal', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              decimal_field: { $gte: 42.43 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with bigintegers', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              big_rank: { $gte: '345678912983' },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });
    });

    describe('Filter less than', () => {
      test('Should match values only less than', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $lt: 42 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.not.arrayContaining([data.product[0]]));

        const res2 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $lt: 43 },
            },
          },
        });

        expect(res2.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with integers', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $lt: 45 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with float', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: { $lt: 21.3 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with decimal', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              decimal_field: { $lt: 46.23 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with bigintegers', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              big_rank: { $lt: 3456789129812 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });
    });

    describe('Filter less than or equal', () => {
      test('Should work correclty on equal values', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $lte: 52 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));

        const res2 = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $lte: 21 },
            },
          },
        });

        expect(res2.body.data).toEqual(expect.not.arrayContaining([data.product[0]]));
      });

      test('Should work with integers', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              rank: { $lte: 42 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with float', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: { $lte: 10.99 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with decimal', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              decimal_field: { $lte: 42.43 },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      test('Should work with bigintegers', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              big_rank: { $lte: '345678912983' },
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });
    });
  });

  describe('Or filtering', () => {
    describe('$or filter', () => {
      test('Supports simple or', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $or: [
                {
                  rank: 42,
                },
                {
                  rank: 82,
                },
              ],
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0], data.product[1]]));
      });

      test('Supports simple or on different fields', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $or: [
                {
                  rank: 42,
                },
                {
                  price: { $gt: 28 },
                },
              ],
            },
          },
        });

        expect(res.body.data).toEqual(
          expect.arrayContaining([data.product[0], data.product[1], data.product[2]])
        );
      });

      test('Supports or with nested and', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $or: [
                {
                  rank: 42,
                },
                [
                  {
                    price: { $gt: 28 },
                  },
                  {
                    rank: 91,
                  },
                ],
              ],
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0], data.product[2]]));
      });

      test('Supports or with nested or', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              $or: [
                {
                  rank: 42,
                },
                [
                  {
                    price: { $gt: 28 },
                  },
                  {
                    $or: [{ rank: 91 }],
                  },
                ],
              ],
            },
          },
        });

        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0], data.product[2]]));
      });
    });
  });

  describe('Implict or', () => {
    test('Filter equals', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: [42, 43],
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter not equals', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: { $ne: [41, 43] },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter contains insensitive', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            name: {
              $containsi: ['Product', '1'],
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter not contains insensitive', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            name: {
              $notContainsi: ['Product', 'Non existent'],
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter contains sensitive', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            name: {
              $contains: ['Product', 'Non existent'],
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter not contains sensitive', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            name: {
              $notContains: ['product', 'Non existent'],
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter greater than', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: { $gt: [12, 56] },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter greater than or equal', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: {
              $gte: [42, 56],
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter less than', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: { $lt: [56, 12] },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Filter less than or equal', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: { $lte: [12, 42] },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });
  });

  describe('Complexe filtering', () => {
    test('Greater than and less than at the same time', async () => {
      let res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: {
              $lte: 42,
              $gte: 42,
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));

      res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: {
              $lt: 43,
              $gt: 41,
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));

      res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            rank: { $lt: 43, $gt: 431 },
          },
        },
      });

      expect(res.body.data).toEqual([]);
    });

    test('Contains and Not contains on same column', async () => {
      let res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            name: {
              $contains: 'Product',
              $notContains: '1',
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining(data.product.slice(1)));

      res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            name: {
              $contains: 'Product 1',
              $notContains: ['2', '3'],
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.not.arrayContaining([data.product[1], data.product[2]]));
      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));

      res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            name: {
              $contains: '2',
              $notContains: 'Product',
            },
          },
        },
      });

      expect(res.body.data).toEqual([]);
    });

    test('Combined filters', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          filters: {
            name: {
              $contains: 'Product',
            },
            rank: {
              $lt: 45,
            },
          },
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });
  });

  describe('Sorting', () => {
    test('Default sorting is asc', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          sort: 'rank',
        },
      });

      expect(res.body.data).toEqual(
        expect.arrayContaining(data.product.slice(0).sort((a, b) => a.rank - b.rank))
      );
    });

    test('Simple sorting', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          sort: 'rank:asc',
        },
      });

      expect(res.body.data).toEqual(
        expect.arrayContaining(data.product.slice(0).sort((a, b) => a.rank - b.rank))
      );

      const res2 = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          sort: 'rank:desc',
        },
      });

      expect(res2.body.data).toEqual(
        expect.arrayContaining(data.product.slice(0).sort((a, b) => b.rank - a.rank))
      );
    });

    test('Multi column sorting', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          sort: 'price:asc,rank:desc',
        },
      });

      [data.product[3], data.product[0], data.product[2], data.product[1]].forEach(
        (expectedPost) => {
          expect(res.body.data).toEqual(expect.arrayContaining([expectedPost]));
        }
      );
    });
  });

  describe('Limit and offset', () => {
    test('Limit', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          pagination: {
            limit: 1,
          },
          sort: 'rank:asc',
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Limit with sorting', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          pagination: {
            limit: 1,
          },
          sort: 'rank:desc',
        },
      });

      expect(res.body.data).toEqual(
        expect.arrayContaining([data.product[data.product.length - 1]])
      );
    });

    test('Offset', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          pagination: {
            start: 1,
          },
          sort: 'rank:asc',
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining(data.product.slice(1)));
    });

    test('Offset with limit', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          pagination: {
            limit: 1,
            start: 1,
          },
          sort: 'rank:asc',
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining(data.product.slice(1, 2)));
    });
  });

  describe('Text query', () => {
    test('Cyrillic query', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          _q: 'Опис',
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[4]]));
    });

    test('Multi word query', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          _q: 'Product description',
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
    });

    test('Multi word cyrillic query', async () => {
      const res = await rq({
        method: 'GET',
        url: '/products',
        qs: {
          _q: 'Опис на продукт',
        },
      });

      expect(res.body.data).toEqual(expect.arrayContaining([data.product[4]]));
    });
  });

  describe('Type casting', () => {
    describe('Booleans', () => {
      test.each(['1', 'true', true, 't'])('Cast truthy booleans %s', async (val) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              isChecked: val,
            },
          },
        });
        expect(res.body.data).toEqual(
          expect.arrayContaining([data.product[0], data.product[2], data.product[4]])
        );
      });

      test.each(['1', 'true', true, 't'])('Cast truthy booleans nested %s', async (val) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              isChecked: {
                $eq: val,
              },
            },
          },
        });
        expect(res.body.data).toEqual(
          expect.arrayContaining([data.product[0], data.product[2], data.product[4]])
        );
      });

      test.each(['1', 'true', true, 't'])('Cast truthy booleans in arrays %s', async (val) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              isChecked: {
                $in: [val],
              },
            },
          },
        });
        expect(res.body.data).toEqual(
          expect.arrayContaining([data.product[0], data.product[2], data.product[4]])
        );
      });

      test.each(['0', 'false', false, 'f'])('Cast truthy booleans %s', async (val) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              isChecked: val,
            },
          },
        });
        expect(res.body.data).toEqual(expect.arrayContaining([data.product[1], data.product[3]]));
      });

      test.each(['0', 'false', false, 'f'])('Cast truthy booleans nested %s', async (val) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              isChecked: {
                $eq: val,
              },
            },
          },
        });
        expect(res.body.data).toEqual(expect.arrayContaining([data.product[1], data.product[3]]));
      });

      test.each(['0', 'false', false, 'f'])('Cast truthy booleans in arrays %s', async (val) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              isChecked: {
                $in: [val],
              },
            },
          },
        });
        expect(res.body.data).toEqual(expect.arrayContaining([data.product[1], data.product[3]]));
      });

      test.each(['FALSE', 'False', 'F'])(
        'Cast falsy booleans case-insensitively %s',
        async (val) => {
          const res = await rq({
            method: 'GET',
            url: '/products',
            qs: {
              filters: {
                isChecked: {
                  $eq: val,
                },
              },
            },
          });

          expect(res.statusCode).toBe(200);
          expect(res.body.data).toHaveLength(2);
          expect(res.body.data).toEqual(expect.arrayContaining([data.product[1], data.product[3]]));
        }
      );

      test.each(['no', 'yes', 'on', 'off', '', ' true ', '2'])(
        'Reject unrecognised boolean %j with a 400',
        async (val) => {
          const res = await rq({
            method: 'GET',
            url: '/products',
            qs: {
              filters: {
                isChecked: {
                  $eq: val,
                },
              },
            },
          });

          expect(res.statusCode).toBe(400);
          expect(res.body.error).toMatchObject({ status: 400, name: 'ValidationError' });
        }
      );

      // The admin users list queries strapi.db.query directly, so the database error
      // reaches the global error middleware instead of the document service.
      test('Reject unrecognised boolean with a 400 on a route querying the database directly', async () => {
        const adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

        const res = await adminRq({
          method: 'GET',
          url: '/admin/users',
          qs: {
            filters: {
              isActive: {
                $eq: 'no',
              },
            },
          },
        });

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toMatchObject({ status: 400, name: 'ValidationError' });
      });
    });

    describe('Numbers', () => {
      test('Cast number', async () => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: '10.99',
            },
          },
        });
        expect(res.body.data).toEqual(expect.arrayContaining([data.product[0]]));
      });

      const numberCasts: Array<[string, string | string[], number[]]> = [
        ['$lte', '10.99', [0]],
        ['$lt', '12', [0]],
        ['$gte', '28.31', [1, 2]],
        ['$gt', '28.30', [1, 2]],
        ['$eq', '10.99', [0]],
        ['$ne', '10.99', [1, 2]],
        ['$not', '10.99', [1, 2]],
        ['$in', ['10.99', '28.31'], [0, 1, 2]],
        ['$in', '10.99', [0]],
        ['$notIn', ['10.99', '28.31'], []],
      ];

      test.each(
        numberCasts.map(
          ([operator, val, expectedIds]) => [operator, format('%s', val), val, expectedIds] as const
        )
      )('Cast number in operator %s - %s', async (operator, _, val, expectedIds) => {
        const res = await rq({
          method: 'GET',
          url: '/products',
          qs: {
            filters: {
              price: {
                [operator]: val,
              },
            },
          },
        });
        expect(res.body.data).toEqual(
          expect.arrayContaining(expectedIds.map((id) => data.product[id]))
        );
      });
    });
  });
});
