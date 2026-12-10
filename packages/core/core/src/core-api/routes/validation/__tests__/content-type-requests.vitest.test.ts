import { describe, test, expect, vi } from 'vitest';
import type { Core, Schema } from '@strapi/types';
import qs from 'qs';
import * as z from 'zod/v4';

import { CoreContentTypeRouteValidator } from '../content-type';

// The private-attribute helpers read the `strapi` global; declare it so they take the
// uncached path instead of throwing a ReferenceError.
vi.stubGlobal('strapi', undefined);

/**
 * Requests the content API accepts at runtime (query parsing in `convert-query-params`,
 * query validation in `validate/validators`, body validation in the entity validator).
 * The route request schemas must accept them too, and parsing must not change them.
 */

const article = {
  uid: 'api::article.article',
  modelType: 'contentType',
  kind: 'collectionType',
  options: { draftAndPublish: true },
  attributes: {
    title: { type: 'string' },
    slug: { type: 'uid', targetField: 'title' },
    views: { type: 'integer' },
    rating: { type: 'float' },
    price: { type: 'decimal' },
    bigCount: { type: 'biginteger' },
    isFeatured: { type: 'boolean', default: false },
    publishDate: { type: 'date' },
    author: { type: 'relation', relation: 'manyToOne', target: 'api::author.author' },
    tags: { type: 'relation', relation: 'manyToMany', target: 'api::tag.tag' },
    blocks: { type: 'dynamiczone', components: ['shared.quote'] },
    // System attribute added by Strapi to draft & publish content types
    publishedAt: {
      type: 'datetime',
      configurable: false,
      writable: true,
      visible: true,
      default() {
        return new Date();
      },
    },
  },
} as unknown as Schema.ContentType;

const strapi = {
  getModel: vi.fn(() => article),
} as unknown as Core.Strapi;

const validator = new CoreContentTypeRouteValidator(strapi, 'api::article.article');

const productValidatorForMedia = new CoreContentTypeRouteValidator(
  {
    getModel: vi.fn(() => ({
      uid: 'api::shop.shop',
      modelType: 'contentType',
      kind: 'collectionType',
      options: { draftAndPublish: false },
      attributes: {
        cover: { type: 'media', multiple: false },
        gallery: { type: 'media', multiple: true },
      },
    })),
  } as unknown as Core.Strapi,
  'api::shop.shop'
);

/** Parses a query string with the `strapi::query` middleware defaults, as for `ctx.query` */
const parseQuery = (queryString: string) => {
  return qs.parse(queryString, { strictNullHandling: true, arrayLimit: 100, depth: 20 });
};

describe('CoreContentTypeRouteValidator accepts valid content API queries', () => {
  const query = validator.queryParams(['fields', 'populate', 'sort', 'filters']);

  test.each([
    ['fields=title'],
    ['fields=title,slug'],
    ['fields[0]=title'],
    ['fields[0]=documentId'],
    ['fields[0]=id&fields[1]=title'],
  ])('fields: %s', (queryString) => {
    const { fields } = parseQuery(queryString);

    expect(query.fields?.safeParse(fields).success).toBe(true);
  });

  test.each([
    ['populate=*'],
    ['populate=author'],
    ['populate=author,tags'],
    ['populate[0]=author&populate[1]=tags'],
    ['populate[author][fields][0]=name'],
    ['populate[author]=true'],
    ['populate[author][populate][0]=avatar'],
    ['populate[blocks][on][shared.quote][fields][0]=text'],
  ])('populate: %s', (queryString) => {
    const { populate } = parseQuery(queryString);

    expect(query.populate?.safeParse(populate).success).toBe(true);
  });

  test.each([
    ['sort=title'],
    ['sort=title:desc'],
    ['sort=title:asc,views:desc'],
    ['sort[0]=createdAt:desc'],
    ['sort[0]=title&sort[1]=views:DESC'],
    ['sort[title]=desc'],
    ['sort[author][name]=asc'],
  ])('sort: %s', (queryString) => {
    const { sort } = parseQuery(queryString);

    expect(query.sort?.safeParse(sort).success).toBe(true);
  });

  test.each([
    ['filters[title][$eq]=a'],
    ['filters[$or][0][title][$eq]=a&filters[$or][1][views][$gt]=10'],
    ['filters[$and][0][title][$eq]=a'],
    ['filters[author][name][$eq]=x'],
    ['filters[documentId][$eq]=wv7wthxsdxj4jvqasrg8soyl'],
    ['filters[id][$in][0]=1'],
  ])('filters: %s', (queryString) => {
    const { filters } = parseQuery(queryString);

    expect(query.filters?.safeParse(filters).success).toBe(true);
  });

  test('parsing keeps the query values unchanged', () => {
    const raw = parseQuery(
      'fields=title,slug&populate[author][fields][0]=name&sort=title:desc&filters[$or][0][title][$eq]=a'
    );

    expect(query.fields?.parse(raw.fields)).toEqual(raw.fields);
    expect(query.populate?.parse(raw.populate)).toEqual(raw.populate);
    expect(query.sort?.parse(raw.sort)).toEqual(raw.sort);
    expect(query.filters?.parse(raw.filters)).toEqual(raw.filters);
  });
});

describe('CoreContentTypeRouteValidator accepts valid content API bodies', () => {
  const documentId = 'wv7wthxsdxj4jvqasrg8soyl';

  test.each([
    ['JSON boolean true', { isFeatured: true }],
    ['JSON boolean false', { isFeatured: false }],
    ['boolean string', { isFeatured: 'true' }],
    ['integer', { views: 10 }],
    ['integer as numeric string', { views: '10' }],
    ['float as numeric string', { rating: '4.5' }],
    ['decimal as numeric string', { price: '9.99' }],
    ['biginteger as string', { bigCount: '9007199254740993' }],
    ['biginteger as number', { bigCount: 123 }],
    ['null clears a date', { publishDate: null }],
    ['null clears a string', { title: null }],
    ['null clears a to-one relation', { author: null }],
    ['to-one relation by documentId', { author: documentId }],
    ['to-one relation by numeric id', { author: 5 }],
    ['to-one relation by object', { author: { documentId, locale: 'fr' } }],
    ['to-one relation connect', { author: { connect: [documentId] } }],
    ['to-one relation disconnect', { author: { disconnect: [documentId] } }],
    ['to-many relation by documentIds', { tags: [documentId] }],
    ['to-many relation by numeric ids', { tags: [1, 2] }],
    [
      'to-many relation connect with position',
      { tags: { connect: [{ documentId, position: { before: documentId } }] } },
    ],
    ['to-many relation set', { tags: { set: [{ documentId, locale: 'en' }] } }],
    ['to-many relation disconnect', { tags: { disconnect: [5] } }],
    ['to-many relation connect and disconnect', { tags: { connect: [1], disconnect: [2] } }],
  ])('%s', (_label, data) => {
    expect(validator.body.safeParse({ data }).success).toBe(true);
    expect(validator.partialBody.safeParse({ data }).success).toBe(true);
  });

  test('parsing a body keeps the relation input unchanged', () => {
    const data = {
      author: { documentId, locale: 'fr' },
      tags: {
        connect: [{ documentId, status: 'draft', position: { end: true } }],
        disconnect: [2],
      },
    };

    expect(validator.body.parse({ data })).toEqual({ data });
  });

  test('parsing a partial update injects no default values', () => {
    expect(validator.partialBody.parse({ data: { views: 5 } })).toEqual({ data: { views: 5 } });
  });

  test('parsing a create body injects no default values', () => {
    expect(validator.body.parse({ data: { title: 'Hello' } })).toEqual({
      data: { title: 'Hello' },
    });
  });
});

describe('CoreContentTypeRouteValidator still rejects invalid content API input', () => {
  test.each([['fields as an object', 'fields[title]=1']])('%s', (_label, queryString) => {
    const query = validator.queryParams(['fields', 'sort']);
    const parsed = parseQuery(queryString);
    const [key] = Object.keys(parsed) as Array<'fields' | 'sort'>;

    expect(query[key]?.safeParse(parsed[key]).success).toBe(false);
  });

  test.each([
    ['integer as non-numeric string', { views: 'ten' }],
    ['boolean as unknown string', { isFeatured: 'yes' }],
    ['relation as boolean', { author: true }],
  ])('%s', (_label, data) => {
    expect(validator.partialBody.safeParse({ data }).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator body presence rules', () => {
  const documentId = 'wv7wthxsdxj4jvqasrg8soyl';

  const product = {
    uid: 'api::product.product',
    modelType: 'contentType',
    kind: 'collectionType',
    options: { draftAndPublish: false },
    attributes: {
      name: { type: 'string', required: true },
      code: { type: 'string', required: true, default: 'none' },
      isActive: { type: 'boolean', required: true, default: true },
      isPinned: { type: 'boolean', required: true },
      stock: { type: 'biginteger' },
      boundedStock: { type: 'biginteger', min: '0', max: '10' },
      nullBoundsStock: { type: 'biginteger', min: null, max: '' },
      hiddenCode: {
        type: 'string',
        required: true,
        conditions: { visible: { '==': [{ var: 'name' }, 'Chair'] } },
      },
      boundedSections: {
        type: 'component',
        component: 'shared.section',
        repeatable: true,
        min: 2,
        max: 3,
      },
      requiredSections: {
        type: 'component',
        component: 'shared.section',
        repeatable: true,
        required: true,
        min: 1,
      },
      boundedWidgets: { type: 'dynamiczone', components: ['shared.quote'], min: 2 },
      content: { type: 'blocks' },
      requiredContent: { type: 'blocks', required: true },
      seo: { type: 'component', component: 'shared.seo', repeatable: false },
      sections: { type: 'component', component: 'shared.section', repeatable: true },
      widgets: { type: 'dynamiczone', components: ['shared.quote'] },
      cover: { type: 'media', multiple: false },
      gallery: { type: 'media', multiple: true },
      requiredGallery: { type: 'media', multiple: true, required: true },
      owner: {
        type: 'relation',
        relation: 'manyToOne',
        target: 'api::author.author',
        required: true,
      },
    },
  } as unknown as Schema.ContentType;

  const productValidator = new CoreContentTypeRouteValidator(
    { getModel: vi.fn(() => product) } as unknown as Core.Strapi,
    'api::product.product'
  );

  const required = {
    name: 'Chair',
    isPinned: false,
    requiredContent: [],
    requiredSections: [{ title: 'Intro' }],
  };

  test('a create body with every required attribute passes', () => {
    expect(productValidator.body.parse({ data: required })).toEqual({ data: required });
  });

  test.each([['name'], ['isPinned'], ['requiredContent'], ['requiredSections']])(
    'a create body without the required attribute %s fails',
    (attributeName) => {
      const data: Record<string, unknown> = { ...required };
      delete data[attributeName];

      expect(productValidator.body.safeParse({ data }).success).toBe(false);
    }
  );

  // The entity validator checks them only with `api.documents.strictRelations`, off by default
  test('required relations and media can be omitted or null', () => {
    expect(productValidator.body.parse({ data: required })).toEqual({ data: required });
    expect(
      productValidator.body.safeParse({ data: { ...required, owner: null, requiredGallery: null } })
        .success
    ).toBe(true);
  });

  test('a required attribute with a default can be omitted on create', () => {
    expect(productValidator.body.safeParse({ data: required }).success).toBe(true);
    expect(productValidator.body.parse({ data: required }).data).not.toHaveProperty('code');
  });

  test('a required attribute rejects null', () => {
    expect(productValidator.body.safeParse({ data: { ...required, name: null } }).success).toBe(
      false
    );
  });

  test('a required boolean accepts null', () => {
    expect(productValidator.body.safeParse({ data: { ...required, isPinned: null } }).success).toBe(
      true
    );
  });

  test.each([
    ['biginteger as string', { stock: '9007199254740993' }],
    ['biginteger as signed string', { stock: ' -42 ' }],
    ['biginteger as number', { stock: 42 }],
    ['biginteger null', { stock: null }],
    // The entity validator does not apply biginteger bounds
    ['biginteger below its min', { boundedStock: '-1' }],
    ['biginteger above its max', { boundedStock: 11 }],
    ['biginteger with null and empty bounds', { nullBoundsStock: '5' }],
    ['repeatable component with min, cleared', { boundedSections: [] }],
    ['repeatable component within min and max', { boundedSections: [{}, {}] }],
    ['dynamic zone with min, cleared', { boundedWidgets: [] }],
    // The entity validator skips entry counts for a draft, so the schema leaves them to it
    ['repeatable component below its min', { boundedSections: [{}] }],
    ['repeatable component above its max', { boundedSections: [{}, {}, {}, {}] }],
    ['dynamic zone below its min', { boundedWidgets: [{ __component: 'shared.quote' }] }],
    ['required repeatable component cleared below its min', { requiredSections: [] }],
    ['blocks', { content: [{ type: 'paragraph', children: [] }] }],
    ['blocks null', { content: null }],
    ['single component', { seo: { title: 'Chair' } }],
    ['single component null', { seo: null }],
    ['repeatable component', { sections: [{ title: 'Intro' }] }],
    ['dynamic zone', { widgets: [{ __component: 'shared.quote', text: 'Hi' }] }],
    ['single media by ID', { cover: 1 }],
    ['single media null', { cover: null }],
    ['multiple media by IDs', { gallery: [1, 2] }],
    ['multiple media by a bare ID', { gallery: 1 }],
    ['multiple media by objects', { gallery: [{ id: 1, url: '/a.png' }] }],
    ['multiple media null', { gallery: null }],
    ['multiple media connect', { gallery: { connect: [1] } }],
    ['multiple media disconnect', { gallery: { disconnect: [{ id: 2 }] } }],
    ['multiple media set', { gallery: { set: [1, 2] } }],
    ['multiple media operations with null', { gallery: { connect: null, set: [1] } }],
    ['to-one relation as an array', { owner: [documentId] }],
    ['to-one relation connect null', { owner: { connect: null, disconnect: [documentId] } }],
  ])('%s', (_label, data) => {
    expect(productValidator.body.safeParse({ data: { ...required, ...data } }).success).toBe(true);
    expect(productValidator.partialBody.parse({ data })).toEqual({ data });
  });

  test.each([
    ['biginteger as boolean', { stock: true }],
    ['biginteger as a non-numeric string', { stock: 'abc' }],
    ['biginteger as a decimal string', { stock: '1.5' }],
    ['blocks as string', { content: 'text' }],
    ['repeatable component null', { sections: null }],
    ['dynamic zone null', { widgets: null }],
    ['multiple media connect as boolean', { gallery: { connect: true } }],
    ['multiple media as junk values', { gallery: [true] }],
    ['single media as boolean', { cover: true }],
    ['multiple media as an operations object without operations', { gallery: { options: {} } }],
  ])('%s fails', (_label, data) => {
    expect(productValidator.partialBody.safeParse({ data }).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator rejects malformed relation operations', () => {
  test.each([
    ['connect as boolean', { author: { connect: true } }],
    ['disconnect as boolean', { tags: { disconnect: false } }],
    ['set with a boolean', { tags: { set: [true] } }],
    ['connect with an object without id or documentId', { tags: { connect: [{ locale: 'fr' }] } }],
    ['an object without id, documentId or operations', { author: { locale: 'fr' } }],
    ['an empty object', { author: {} }],
    ['an operations object whose operations are all undefined', { author: { connect: undefined } }],
  ])('%s', (_label, data) => {
    expect(validator.partialBody.safeParse({ data }).success).toBe(false);
  });

  // `null` skips an operation, so an object with only `null` operations is a no-op
  test('an operations object with a null connect passes', () => {
    const data = { author: { connect: null } };

    expect(validator.partialBody.parse({ data })).toEqual({ data });
  });
});

describe('CoreContentTypeRouteValidator numeric strings', () => {
  const MAX_LENGTH = 100;

  test.each([['rating'], ['price'], ['views']])(
    'a valid 50,000-digit %s string is rejected by the length cap',
    (attributeName) => {
      const data = { [attributeName]: '1'.repeat(50_000) };

      expect(validator.partialBody.safeParse({ data }).success).toBe(false);
    }
  );

  test.each([['rating'], ['price'], ['views']])(
    'a %s string of exactly 100 characters passes, 101 fails',
    (attributeName) => {
      const atCap = '1'.repeat(MAX_LENGTH);
      const overCap = '1'.repeat(MAX_LENGTH + 1);

      expect(validator.partialBody.safeParse({ data: { [attributeName]: atCap } }).success).toBe(
        true
      );
      expect(validator.partialBody.safeParse({ data: { [attributeName]: overCap } }).success).toBe(
        false
      );
    }
  );

  test.each([['1'], ['-1.5'], ['.5'], ['1.'], ['1e3'], [' 2.5E-3 ']])(
    'float accepts %j',
    (value) => {
      expect(validator.partialBody.safeParse({ data: { rating: value } }).success).toBe(true);
    }
  );

  test.each([['1.2.3'], ['e3'], ['1e'], ['--1'], ['']])('float rejects %j', (value) => {
    expect(validator.partialBody.safeParse({ data: { rating: value } }).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator query shapes', () => {
  const query = validator.queryParams(['fields', 'populate', 'sort', 'filters']);

  // The document service reads a root array as an object with numeric keys and fails
  test('root-array filters fail', () => {
    const { filters } = parseQuery('filters[0][title][$eq]=a&filters[1][views][$gt]=1');

    expect(Array.isArray(filters)).toBe(true);
    expect(query.filters?.safeParse(filters).success).toBe(false);
  });

  test.each([['fields'], ['populate'], ['sort'], ['filters']])(
    'a bare ?%s parses to null and passes',
    (param) => {
      // The query middleware parses with `strictNullHandling`
      const parsed = parseQuery(param) as Record<string, unknown>;

      expect(parsed[param]).toBeNull();
      expect(query[param as 'fields']?.safeParse(parsed[param]).success).toBe(true);
    }
  );

  test.each([['sort=title:Desc'], ['sort[title]=Desc'], ['sort[author][name]=aSc']])(
    'sort accepts a direction in any case: %s',
    (queryString) => {
      const { sort } = parseQuery(queryString);

      expect(query.sort?.safeParse(sort).success).toBe(true);
    }
  );
});

describe('CoreContentTypeRouteValidator and __proto__ keys', () => {
  test('filters drop a __proto__ key and do not pollute prototypes', () => {
    const filters = JSON.parse('{"__proto__": {"polluted": true}, "title": {"$eq": "a"}}');
    const { filters: schema } = validator.queryParams(['filters']);

    const parsed = schema?.parse(filters) as Record<string, unknown>;

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(parsed.title).toEqual({ $eq: 'a' });
    expect(Object.hasOwn(filters, '__proto__')).toBe(true);
    expect(Object.hasOwn(parsed, '__proto__')).toBe(false);
  });

  test('a body drops __proto__ keys and does not pollute prototypes', () => {
    const data = JSON.parse(
      '{"author": {"documentId": "abc", "__proto__": {"polluted": true}}, "__proto__": {"polluted": true}}'
    );

    const parsed = validator.partialBody.parse({ data }) as { data: Record<string, unknown> };

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(parsed.data)).toBe(Object.prototype);
    expect(parsed.data.author).toEqual({ documentId: 'abc' });
    expect(Object.hasOwn(parsed.data, '__proto__')).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator biginteger input', () => {
  test.each([[{}], [[1]], [1.5], ['']])('rejects %j without throwing', (value) => {
    expect(validator.partialBody.safeParse({ data: { bigCount: value } }).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator sort follows the runtime', () => {
  const { sort } = validator.queryParams(['sort']);

  // The runtime ignores a sort with no field to sort on (`hasSort`)
  test.each([['sort[title]='], ['sort[]'], ['sort='], ['sort[title]=&sort[views]=']])(
    'an empty sort passes: %s',
    (queryString) => {
      const parsed = parseQuery(queryString);

      expect(sort?.safeParse(parsed.sort).success).toBe(true);
    }
  );

  test.each([['sort[title]=&sort[views]=desc'], ['sort[title]= desc ']])(
    'a sort object with blank and valid directions passes: %s',
    (queryString) => {
      const parsed = parseQuery(queryString);

      expect(sort?.safeParse(parsed.sort).success).toBe(true);
    }
  );

  // The runtime throws `InvalidOrderError` for these
  test.each([
    ['sort=title:up'],
    ['sort=title:asc,views:up'],
    ['sort=title:'],
    ['sort[0]=title:up'],
    ['sort[title]=up'],
    ['sort[author][name]=up'],
    ['sort[0][title]=up'],
  ])('an invalid direction fails: %s', (queryString) => {
    const parsed = parseQuery(queryString);

    expect(sort?.safeParse(parsed.sort).success).toBe(false);
  });

  test('a null direction next to a valid one fails, as the runtime throws on it', () => {
    expect(sort?.safeParse({ title: null, views: 'asc' }).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator conditionally visible attributes', () => {
  const page = {
    uid: 'api::page.page',
    modelType: 'contentType',
    kind: 'collectionType',
    options: { draftAndPublish: false },
    attributes: {
      kind: { type: 'string' },
      url: {
        type: 'string',
        required: true,
        conditions: { visible: { '==': [{ var: 'kind' }, 'link'] } },
      },
    },
  } as unknown as Schema.ContentType;

  const pageValidator = new CoreContentTypeRouteValidator(
    { getModel: vi.fn(() => page) } as unknown as Core.Strapi,
    'api::page.page'
  );

  // The entity validator skips every check of an attribute its `conditions.visible` rule hides
  test.each([
    ['omitted', { kind: 'text' }],
    ['null', { kind: 'text', url: null }],
  ])('a required attribute with a visibility rule can be %s', (_label, data) => {
    expect(pageValidator.body.parse({ data })).toEqual({ data });
  });
});

describe('CoreContentTypeRouteValidator numeric bounds follow the entity validator', () => {
  const stats = {
    uid: 'api::stat.stat',
    modelType: 'contentType',
    kind: 'collectionType',
    options: { draftAndPublish: false },
    attributes: {
      maxOnly: { type: 'integer', max: 10 },
      minOnly: { type: 'float', min: 1.5 },
      bounded: { type: 'decimal', min: 0, max: 100 },
      stringBounds: { type: 'integer', min: '2', max: '4' },
      shortName: { type: 'string', maxLength: 3 },
      longName: { type: 'string', minLength: 2 },
    },
  } as unknown as Schema.ContentType;

  const statsValidator = new CoreContentTypeRouteValidator(
    { getModel: vi.fn(() => stats) } as unknown as Core.Strapi,
    'api::stat.stat'
  );

  const parses = (data: Record<string, unknown>) => {
    return statsValidator.partialBody.safeParse({ data }).success;
  };

  test.each([
    [{ maxOnly: 10 }, true],
    [{ maxOnly: '10' }, true],
    [{ maxOnly: 11 }, false],
    [{ maxOnly: '11' }, false],
    [{ minOnly: 1.5 }, true],
    // `min` is left to the entity validator, which skips it for a draft
    [{ minOnly: '1.4' }, true],
    [{ minOnly: 1.4 }, true],
    [{ bounded: '100' }, true],
    [{ bounded: '100.01' }, false],
    [{ bounded: '-1' }, true],
    [{ stringBounds: '3' }, true],
    [{ stringBounds: 5 }, false],
    [{ shortName: 'abcd' }, false],
    [{ shortName: 'abc' }, true],
    // `minLength` is left to the entity validator, which skips it for a draft
    [{ longName: 'a' }, true],
    [{ longName: 'ab' }, true],
  ])('%j passes: %s', (data, expected) => {
    expect(parses(data)).toBe(expected);
  });
});

describe('CoreContentTypeRouteValidator numeric strings follow the yup cast', () => {
  // The entity validator casts with yup `number()`, which reads exponents and decimals
  test.each([['1e3'], ['1.0'], ['1.'], ['1.5e1'], [' +5 '], ['00012'], ['1E3']])(
    'integer accepts %j',
    (value) => {
      expect(validator.partialBody.safeParse({ data: { views: value } }).success).toBe(true);
    }
  );

  test.each([['1.5'], ['-.5'], ['1e1000'], ['1e'], ['abc'], ['']])(
    'integer rejects %j',
    (value) => {
      expect(validator.partialBody.safeParse({ data: { views: value } }).success).toBe(false);
    }
  );

  test('float rejects a value that is not finite', () => {
    expect(validator.partialBody.safeParse({ data: { rating: '1e1000' } }).success).toBe(false);
  });

  // The OpenAPI document keeps the pattern without its flags, so it must not rely on them
  test.each([['rating'], ['price'], ['views']])(
    'the %s pattern matches upper-case exponents without flags',
    (attributeName) => {
      const jsonSchema: unknown = z.toJSONSchema(validator.partialBody, { io: 'input' });
      const { properties } = (
        jsonSchema as { properties: { data: { properties: Record<string, unknown> } } }
      ).properties.data;
      const patterns = JSON.stringify(properties[attributeName]).match(
        /"pattern":"((?:[^"\\]|\\.)*)"/g
      );

      expect(patterns).not.toBeNull();
      for (const entry of patterns ?? []) {
        const source = JSON.parse(`{${entry}}`).pattern as string;
        expect(new RegExp(source).test('2E3')).toBe(true);
      }
    }
  );
});

describe('CoreContentTypeRouteValidator relation reference status and position', () => {
  const documentId = 'wv7wthxsdxj4jvqasrg8soyl';

  // Inside an operation, `getRelationTargetStatus` reads `null` as no status and any other value
  // than `published` as draft
  test.each([
    ['a connect with a null status', { tags: { connect: [{ documentId, status: null }] } }],
    ['a connect with another status', { tags: { connect: [{ documentId, status: 'modified' }] } }],
    ['a set with a status', { tags: { set: [{ documentId, status: 'published' }] } }],
    [
      'a connect with a status and a position',
      { tags: { connect: [{ documentId, status: 'published', position: { end: true } }] } },
    ],
    [
      'a connect by id with a position',
      { tags: { connect: [{ id: 1, position: { start: true } }] } },
    ],
  ])('%s passes', (_label, data) => {
    expect(validator.partialBody.safeParse({ data }).success).toBe(true);
    expect(validator.partialBody.parse({ data })).toEqual({ data });
  });

  test.each([
    ['a non-string status', { tags: { connect: [{ documentId, status: 1 }] } }],
    ['a non-object position', { tags: { connect: [{ documentId, position: 'end' }] } }],
    ['an id item with a non-object position', { tags: { connect: [{ id: 1, position: 'end' }] } }],
  ])('a connect with %s fails', (_label, data) => {
    expect(validator.partialBody.safeParse({ data }).success).toBe(false);
  });

  // A direct reference declares no status or position: input validation reads its other keys as
  // attributes of the related entry
  test.each([
    ['an id reference', { author: { id: 1, status: 1, locale: 2 } }],
    ['a documentId reference', { author: { documentId, status: 1, position: 'end' } }],
  ])('%s keeps undeclared keys as sent', (_label, data) => {
    expect(validator.partialBody.parse({ data })).toEqual({ data });
  });
});

describe('CoreContentTypeRouteValidator single media empty updates', () => {
  // The entity manager reads `{}` and `{ options }` as an empty delta and keeps the file
  test.each([
    ['an empty object', { cover: {} }],
    ['options only', { cover: { options: { strict: false } } }],
  ])('a partial update of a populated single media with %s passes', (_label, data) => {
    expect(productValidatorForMedia.partialBody.parse({ data })).toEqual({ data });
  });

  test.each([
    ['a malformed operation', { cover: { connect: true } }],
    ['an unknown key', { cover: { strict: false } }],
  ])('a single media with %s fails', (_label, data) => {
    expect(productValidatorForMedia.partialBody.safeParse({ data }).success).toBe(false);
  });

  test('a multiple media still needs a reference or an operation', () => {
    expect(productValidatorForMedia.partialBody.safeParse({ data: { gallery: {} } }).success).toBe(
      false
    );
  });
});

describe('CoreContentTypeRouteValidator skips the bounds of conditionally visible attributes', () => {
  const form = {
    uid: 'api::form.form',
    modelType: 'contentType',
    kind: 'collectionType',
    options: { draftAndPublish: false },
    attributes: {
      kind: { type: 'string' },
      steps: {
        type: 'component',
        component: 'shared.step',
        repeatable: true,
        required: true,
        min: 2,
        max: 3,
        conditions: { visible: { '==': [{ var: 'kind' }, 'wizard'] } },
      },
      blocks: {
        type: 'dynamiczone',
        components: ['shared.quote'],
        min: 2,
        conditions: { visible: { '==': [{ var: 'kind' }, 'page'] } },
      },
      code: {
        type: 'string',
        minLength: 5,
        conditions: { visible: { '==': [{ var: 'kind' }, 'coupon'] } },
      },
      score: {
        type: 'integer',
        min: 10,
        conditions: { visible: { '==': [{ var: 'kind' }, 'quiz'] } },
      },
      contact: {
        type: 'email',
        conditions: { visible: { '==': [{ var: 'kind' }, 'lead'] } },
      },
      customContact: {
        type: 'customField',
        customField: 'plugin::forms.contact',
        conditions: { visible: { '==': [{ var: 'kind' }, 'lead'] } },
      },
      customPlan: {
        type: 'customField',
        customField: 'plugin::forms.plan',
        enum: ['free', 'pro'],
        conditions: { visible: { '==': [{ var: 'kind' }, 'paid'] } },
      },
      cappedScore: {
        type: 'integer',
        max: 5,
        conditions: { visible: { '==': [{ var: 'kind' }, 'quiz'] } },
      },
      shortCode: {
        type: 'string',
        maxLength: 3,
        conditions: { visible: { '==': [{ var: 'kind' }, 'coupon'] } },
      },
      plan: {
        type: 'enumeration',
        enum: ['free', 'pro'],
        conditions: { visible: { '==': [{ var: 'kind' }, 'paid'] } },
      },
    },
  } as unknown as Schema.ContentType;

  const formValidator = new CoreContentTypeRouteValidator(
    {
      getModel: vi.fn(() => form),
      // The custom field stores an email
      // The custom fields store an email and an enumeration
      get: vi.fn(() => ({
        get: vi.fn((uid: string) =>
          uid === 'plugin::forms.plan' ? { type: 'enumeration' } : { type: 'email' }
        ),
      })),
    } as unknown as Core.Strapi,
    'api::form.form'
  );

  // The entity validator skips every check while the rule hides the attribute
  test.each([
    ['a repeatable component below its min', { steps: [] }],
    ['a repeatable component above its max', { steps: [{}, {}, {}, {}] }],
    ['a dynamic zone below its min', { blocks: [{ __component: 'shared.quote' }] }],
    ['a string below its minLength', { code: '' }],
    ['an integer below its min', { score: 1 }],
    ['an email that is not an email', { contact: 'not an email' }],
    ['an email custom field that is not an email', { customContact: 'not an email' }],
    ['an enumeration value outside the enum', { plan: '' }],
    ['an enumeration custom field value outside the enum', { customPlan: 'gold' }],
    ['an integer above its max', { cappedScore: 10 }],
    ['a string longer than its maxLength', { shortCode: 'abcd' }],
  ])('%s passes', (_label, data) => {
    expect(formValidator.body.safeParse({ data: { kind: 'other', ...data } }).success).toBe(true);
  });

  test('the attribute type still applies', () => {
    expect(formValidator.partialBody.safeParse({ data: { score: 'ten' } }).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator biginteger strings', () => {
  test('a biginteger string of exactly 100 characters passes, 101 fails', () => {
    expect(validator.partialBody.safeParse({ data: { bigCount: '1'.repeat(100) } }).success).toBe(
      true
    );
    expect(validator.partialBody.safeParse({ data: { bigCount: '1'.repeat(101) } }).success).toBe(
      false
    );
  });

  test.each([['0x10'], ['0b11'], ['0o7'], ['1 2']])('rejects %j', (value) => {
    expect(validator.partialBody.safeParse({ data: { bigCount: value } }).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator numeric strings in other bases', () => {
  // yup also casts these, the schemas accept decimal and exponent notation only
  test.each([['0x10'], ['0b11'], ['0o7'], ['1 2']])('integer and float reject %j', (value) => {
    expect(validator.partialBody.safeParse({ data: { views: value } }).success).toBe(false);
    expect(validator.partialBody.safeParse({ data: { rating: value } }).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator drops keys a body cannot write', () => {
  test('unknown keys and non-writable attributes are dropped from the parse result', () => {
    const locked = {
      uid: 'api::locked.locked',
      modelType: 'contentType',
      kind: 'collectionType',
      options: { draftAndPublish: false },
      attributes: {
        title: { type: 'string' },
        slugHash: { type: 'string', writable: false },
      },
    } as unknown as Schema.ContentType;

    const lockedValidator = new CoreContentTypeRouteValidator(
      { getModel: vi.fn(() => locked) } as unknown as Core.Strapi,
      'api::locked.locked'
    );

    const parsed = lockedValidator.body.parse({
      data: { title: 'Hello', slugHash: 'abc', unknown: 1 },
      meta: { extra: true },
    });

    expect(parsed).toEqual({ data: { title: 'Hello' } });
  });
});

describe('CoreContentTypeRouteValidator length bounds on string attributes', () => {
  const profile = {
    uid: 'api::profile.profile',
    modelType: 'contentType',
    kind: 'collectionType',
    options: { draftAndPublish: false },
    attributes: {
      handle: { type: 'uid', minLength: 3, maxLength: 5 },
      contact: { type: 'email', minLength: 8, maxLength: 12 },
      bio: { type: 'text', minLength: 2, maxLength: 4 },
      widgets: { type: 'dynamiczone', components: ['shared.quote'], max: 1 },
      rank: { type: 'integer', min: 1.9, max: 3.9 },
    },
  } as unknown as Schema.ContentType;

  const profileValidator = new CoreContentTypeRouteValidator(
    { getModel: vi.fn(() => profile) } as unknown as Core.Strapi,
    'api::profile.profile'
  );

  const parses = (data: Record<string, unknown>) => {
    return profileValidator.partialBody.safeParse({ data }).success;
  };

  test.each([
    [{ handle: 'abc' }, true],
    [{ handle: 'abcde' }, true],
    [{ handle: 'ab' }, true],
    [{ handle: 'abcdef' }, false],
    [{ contact: 'ab@cd.fr' }, true],
    [{ contact: 'a@cd.fr' }, true],
    [{ contact: 'abcd@cdef.fr' }, true],
    [{ contact: 'abcde@cdef.fr' }, false],
    [{ bio: 'ab' }, true],
    [{ bio: 'a' }, true],
    [{ bio: 'abcde' }, false],
    [{ widgets: [{ __component: 'shared.quote' }] }, true],
    // Entry counts are left to the entity validator, which skips them for a draft
    [{ widgets: [{ __component: 'shared.quote' }, { __component: 'shared.quote' }] }, true],
    // The entity validator truncates the integer `max` (`_.toInteger`): 3.9 -> 3. `min` is left to it
    [{ rank: '3' }, true],
    [{ rank: 4 }, false],
    [{ rank: 0 }, true],
  ])('%j passes: %s', (data, expected) => {
    expect(parses(data)).toBe(expected);
  });
});

describe('CoreContentTypeRouteValidator sort as an array of objects', () => {
  const { sort } = validator.queryParams(['sort']);

  test.each([['sort[0][title]=asc&sort[1][views]=desc'], ['sort[0][author][name]=desc']])(
    'passes: %s',
    (queryString) => {
      const parsed = parseQuery(queryString);

      expect(Array.isArray(parsed.sort)).toBe(true);
      expect(sort?.parse(parsed.sort)).toEqual(parsed.sort);
    }
  );

  test('fails with an invalid direction in one of the objects', () => {
    const parsed = parseQuery('sort[0][title]=asc&sort[1][views]=up');

    expect(sort?.safeParse(parsed.sort).success).toBe(false);
  });
});

describe('CoreContentTypeRouteValidator draft updates follow the entity validator', () => {
  // For a draft, the entity validator skips `min`, `minLength`, entry counts and the email format,
  // and applies `max`, `maxLength` and enumeration values
  const article = {
    uid: 'api::draft.draft',
    modelType: 'contentType',
    kind: 'collectionType',
    options: { draftAndPublish: true },
    attributes: {
      views: { type: 'integer', min: 5 },
      score: { type: 'float', max: 10 },
      title: { type: 'string', minLength: 10 },
      code: { type: 'string', maxLength: 3 },
      secret: { type: 'password', minLength: 8 },
      contact: { type: 'email' },
      kind: { type: 'enumeration', enum: ['a', 'b'] },
      steps: { type: 'component', component: 'shared.step', repeatable: true, min: 2, max: 3 },
      widgets: { type: 'dynamiczone', components: ['shared.quote'], min: 1, max: 1 },
    },
  } as unknown as Schema.ContentType;

  const draftValidator = new CoreContentTypeRouteValidator(
    { getModel: vi.fn(() => article) } as unknown as Core.Strapi,
    'api::draft.draft'
  );

  test.each([
    ['a lone min', { views: 1 }],
    ['a lone min on a numeric string', { views: '1' }],
    ['a lone minLength', { title: 'short' }],
    ['a password shorter than its minLength', { secret: 'abc' }],
    ['an email that is not an email yet', { contact: 'draft@' }],
    ['a repeatable component below its min', { steps: [{}] }],
    ['a repeatable component above its max', { steps: [{}, {}, {}, {}] }],
    ['a dynamic zone above its max', { widgets: [{}, {}] }],
  ])('a draft partial update with %s passes', (_label, data) => {
    expect(draftValidator.partialBody.parse({ data })).toEqual({ data });
  });

  test.each([
    ['a value above its max', { score: 11 }],
    ['a string longer than its maxLength', { code: 'abcd' }],
    ['a value outside the enumeration', { kind: 'c' }],
  ])('a draft partial update with %s fails', (_label, data) => {
    expect(draftValidator.partialBody.safeParse({ data }).success).toBe(false);
  });
});
