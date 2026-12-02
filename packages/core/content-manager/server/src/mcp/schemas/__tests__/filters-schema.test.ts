import { z } from '@strapi/utils';
import type { Struct } from '@strapi/types';
import { buildFiltersSchema } from '../filters-schema';

const attributes = {
  title: { type: 'string' },
  rank: { type: 'integer' },
  featured: { type: 'boolean' },
} as unknown as Struct.SchemaAttributes;

/**
 * Counts how many times the schema builder reads attribute definitions, which happens once per
 * construction of the recursive filters object.
 */
const withReadCounter = (source: Struct.SchemaAttributes) => {
  const counter = { reads: 0 };
  const proxy = new Proxy(source, {
    get(target, key, receiver) {
      if (typeof key === 'string' && key in target) {
        counter.reads += 1;
      }
      return Reflect.get(target, key, receiver);
    },
  });
  return { attributes: proxy, counter };
};

describe('buildFiltersSchema', () => {
  test('accepts field operators and logical operators', () => {
    const schema = buildFiltersSchema(attributes);

    expect(schema.safeParse({ title: { $contains: 'a' } }).success).toBe(true);
    expect(schema.safeParse({ $or: [{ rank: { $gt: 1 } }, { featured: true }] }).success).toBe(
      true
    );
    expect(schema.safeParse({ $not: { title: 'a' } }).success).toBe(true);
    expect(schema.safeParse({ unknown: 'a' }).success).toBe(false);
  });

  test.each(['$null', '$notNull'])('takes a boolean %s operand on every field type', (operator) => {
    const schema = buildFiltersSchema({
      ...attributes,
      status: { type: 'enumeration', enum: ['draft', 'live'] },
    } as unknown as Struct.SchemaAttributes);

    for (const field of ['title', 'rank', 'featured', 'status']) {
      expect(schema.safeParse({ [field]: { [operator]: true } }).success).toBe(true);
      expect(schema.safeParse({ [field]: { [operator]: false } }).success).toBe(true);
    }

    // The query layer rejects non-boolean operands, so the schema does not offer them.
    expect(schema.safeParse({ status: { [operator]: 'draft' } }).success).toBe(false);
    expect(schema.safeParse({ title: { [operator]: 'a' } }).success).toBe(false);
    expect(schema.safeParse({ rank: { [operator]: 2 } }).success).toBe(false);
  });

  test('builds the recursive filters object once, however often it is traversed', () => {
    const counted = withReadCounter(attributes);
    const schema = buildFiltersSchema(counted.attributes);
    counted.counter.reads = 0;

    z.toJSONSchema(schema, { io: 'input' });
    z.toJSONSchema(schema, { io: 'input' });
    schema.safeParse({ $and: [{ $or: [{ title: 'a' }] }] });

    // One read per scalar field: the lazy object is constructed a single time.
    expect(counted.counter.reads).toBe(Object.keys(attributes).length);
  });
});

/**
 * Nested filters: component fields are filterable when a `getModel` resolver is supplied.
 *
 * Relation targets are intentionally NOT expanded into nested filters: filtering on a
 * related entry's fields would let a caller probe fields/entries of the target type
 * that their own read permission on the source type does not grant (the permission
 * checker only sanitizes against the source type's fields, not the target's).
 */
const rootAttributes = {
  title: { type: 'string' },
  count: { type: 'integer' },
  author: { type: 'relation', relation: 'manyToOne', target: 'api::author.author' },
  reviewer: { type: 'relation', relation: 'oneToOne', target: 'admin::user' },
  seo: { type: 'component', component: 'shared.seo' },
} as unknown as Struct.SchemaAttributes;

const models: Record<string, { attributes: Struct.SchemaAttributes }> = {
  'api::author.author': {
    attributes: {
      name: { type: 'string' },
      age: { type: 'integer' },
      posts: { type: 'relation', relation: 'oneToMany', target: 'api::post.post' },
    } as unknown as Struct.SchemaAttributes,
  },
  'shared.seo': {
    attributes: {
      metaTitle: { type: 'string' },
    } as unknown as Struct.SchemaAttributes,
  },
};

const getModel = (uid: string) => models[uid];

describe('buildFiltersSchema — nested filters (with getModel)', () => {
  const schema = buildFiltersSchema(rootAttributes, null, getModel);

  it('still accepts top-level scalar filters', () => {
    expect(schema.safeParse({ title: { $eq: 'x' } }).success).toBe(true);
    expect(schema.safeParse({ count: { $gt: 3 } }).success).toBe(true);
  });

  it('accepts a nested component field filter', () => {
    expect(schema.safeParse({ seo: { metaTitle: { $eq: 'Home' } } }).success).toBe(true);
  });

  it('takes a boolean $null operand on a nested component field', () => {
    expect(schema.safeParse({ seo: { metaTitle: { $null: true } } }).success).toBe(true);
    expect(schema.safeParse({ seo: { metaTitle: { $null: 'x' } } }).success).toBe(false);
  });

  it('does not expand relation targets into nested filters', () => {
    expect(schema.safeParse({ author: { name: { $contains: 'a' } } }).success).toBe(false);
    expect(schema.safeParse({ author: { age: { $gte: 18 } } }).success).toBe(false);
  });

  it('does not expose admin::user relation targets for nested filtering', () => {
    expect(schema.safeParse({ reviewer: { firstname: { $eq: 'x' } } }).success).toBe(false);
  });

  it('still supports logical operators combining nested (component) filters', () => {
    expect(
      schema.safeParse({
        $and: [{ title: { $eq: 'x' } }, { seo: { metaTitle: { $eq: 'Home' } } }],
      }).success
    ).toBe(true);
  });
});

describe('buildFiltersSchema — backward compatibility (no getModel)', () => {
  const schema = buildFiltersSchema(rootAttributes, null);

  it('accepts top-level scalar filters', () => {
    expect(schema.safeParse({ title: { $eq: 'x' } }).success).toBe(true);
  });

  it('does NOT accept nested relation filters when no resolver is supplied', () => {
    expect(schema.safeParse({ author: { name: { $eq: 'x' } } }).success).toBe(false);
  });
});
