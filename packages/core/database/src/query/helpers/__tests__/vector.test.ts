import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';

import VectorField, { toVector } from '../../../fields/vector';
import {
  VectorSearchNotSupportedError,
  assertDimensions,
  toMetric,
  toNearOperand,
  toNearestOperand,
  vectorDistance,
} from '../vector';
import {
  cosineDistance,
  innerProduct,
  l1Distance,
  l2Distance,
} from '../../../dialects/sqlite/vector-functions';

const column = sql`${sql.identifier('t0')}.${sql.identifier('embedding')}`;

describe('vector field', () => {
  const field = new VectorField({});

  test('writes the JSON text of the vector', () => {
    expect(field.toDB([1, 0.5, -2])).toBe('[1,0.5,-2]');
    expect(field.toDB('[1, 2]')).toBe('[1,2]');
    expect(field.toDB(null)).toBeNull();
  });

  test('rejects values that are not vectors', () => {
    expect(() => field.toDB([])).toThrow('non-empty array');
    expect(() => field.toDB([1, 'a'])).toThrow('finite numbers');
    expect(() => field.toDB([1, Infinity])).toThrow('finite numbers');
    expect(() => field.toDB({ a: 1 })).toThrow('non-empty array');
  });

  test('reads pgvector text, JSON text and parsed arrays', () => {
    expect(field.fromDB('[1,2,3]')).toEqual([1, 2, 3]);
    expect(field.fromDB([1, 2])).toEqual([1, 2]);
    expect(field.fromDB(null)).toBeNull();
  });

  test('toVector accepts numeric strings', () => {
    expect(toVector(['1', '2.5'])).toEqual([1, 2.5]);
  });
});

describe('vectorDistance', () => {
  test('uses the pgvector operator of each metric, with the vector bound', () => {
    const dialect = new PgDialect();
    const cases = { cosine: '<=>', l2: '<->', innerProduct: '<#>', l1: '<+>' } as const;

    for (const [metric, operator] of Object.entries(cases)) {
      const query = dialect.sqlToQuery(
        vectorDistance('postgres', column, [1, 2], metric as keyof typeof cases)
      );
      expect(query.sql).toBe(`("t0"."embedding" ${operator} $1::vector)`);
      expect(query.params).toEqual(['[1,2]']);
    }
  });

  test('calls the registered function on sqlite', () => {
    const query = new SQLiteSyncDialect().sqlToQuery(
      vectorDistance('sqlite', column, [1, 2], 'l2')
    );
    expect(query.sql).toBe('strapi_vector_l2_distance("t0"."embedding", ?)');
    expect(query.params).toEqual(['[1,2]']);
  });

  test('is not supported on mysql', () => {
    expect(() => vectorDistance('mysql', column, [1], 'cosine')).toThrow(
      VectorSearchNotSupportedError
    );
  });
});

describe('operands', () => {
  test('$nearest takes a vector or { vector, metric }', () => {
    expect(toNearestOperand([1, 2])).toEqual({ vector: [1, 2], metric: 'cosine' });
    expect(toNearestOperand({ vector: [1, 2], metric: 'l2' })).toEqual({
      vector: [1, 2],
      metric: 'l2',
    });
    expect(() => toNearestOperand({ metric: 'l2' })).toThrow();
  });

  test('$near needs a vector and a distance', () => {
    expect(toNearOperand({ vector: [1], distance: '0.5' })).toEqual({
      vector: [1],
      distance: 0.5,
      metric: 'cosine',
    });
    expect(() => toNearOperand({ vector: [1] })).toThrow('distance');
    expect(() => toNearOperand([1])).toThrow();
  });

  test('unknown metrics are rejected', () => {
    expect(() => toMetric('manhattan')).toThrow('Unknown vector metric');
  });

  test('dimensions are checked', () => {
    expect(() => assertDimensions([1, 2], 3, 'embedding')).toThrow('expected 3');
    expect(() => assertDimensions([1, 2, 3], 3, 'embedding')).not.toThrow();
  });
});

describe('sqlite vector functions', () => {
  test('match pgvector semantics', () => {
    expect(cosineDistance('[1,0]', '[0,1]')).toBeCloseTo(1);
    expect(cosineDistance('[1,1]', '[2,2]')).toBeCloseTo(0);
    expect(l2Distance('[0,0]', '[3,4]')).toBe(5);
    expect(innerProduct('[1,2]', '[3,4]')).toBe(-11);
    expect(l1Distance('[0,0]', '[3,-4]')).toBe(7);
  });

  test('null vectors give null, mismatched dimensions throw', () => {
    expect(cosineDistance(null, '[1]')).toBeNull();
    expect(() => l2Distance('[1]', '[1,2]')).toThrow('different dimensions');
  });
});
