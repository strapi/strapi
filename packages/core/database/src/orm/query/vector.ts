/**
 * Nearest-neighbour queries on vector attributes, for the Drizzle query engine.
 *
 * - Postgres: pgvector's distance operators, through Drizzle's helpers (`cosineDistance`, ...).
 * - SQLite: the functions registered on each connection (`dialects/sqlite/vector-functions.ts`).
 * - MySQL: vectors are stored, but not searched.
 *
 * Every metric is a distance: smaller is closer. The query vector is a bound parameter.
 */
import { cosineDistance, innerProduct, l1Distance, l2Distance, sql, type SQL } from 'drizzle-orm';

import { toVector } from '../../fields/vector';
import { SQLITE_VECTOR_FUNCTIONS } from '../../dialects/sqlite/vector-functions';
import { InvalidVectorError } from '../../errors';
import type { OrmDialect } from '../tables';

export type VectorMetric = 'cosine' | 'l2' | 'innerProduct' | 'l1';

export const VECTOR_METRICS: readonly VectorMetric[] = ['cosine', 'l2', 'innerProduct', 'l1'];

/** `innerProduct` is pgvector's negative inner product (`<#>`), so smaller is closer here too */
const PG_DISTANCES: Record<VectorMetric, (column: SQL, vector: number[]) => SQL> = {
  cosine: (column, vector) => cosineDistance(column, vector),
  l2: (column, vector) => l2Distance(column, vector),
  innerProduct: (column, vector) => innerProduct(column, vector),
  l1: (column, vector) => l1Distance(column, vector),
};

export class VectorSearchNotSupportedError extends InvalidVectorError {
  constructor(dialect: string) {
    super(
      `Vector search is not supported on ${dialect}. Vectors can be stored, but nearest-neighbour queries need postgres (with pgvector) or sqlite.`
    );
    this.name = 'VectorSearchNotSupportedError';
  }
}

export const toMetric = (value: unknown): VectorMetric => {
  if (value === undefined || value === null) {
    return 'cosine';
  }

  if (typeof value === 'string' && (VECTOR_METRICS as readonly string[]).includes(value)) {
    return value as VectorMetric;
  }

  throw new InvalidVectorError(
    `Unknown vector metric ${JSON.stringify(value)}: use one of ${VECTOR_METRICS.join(', ')}`
  );
};

/** The distance between a vector column and a vector */
export const vectorDistance = (
  dialect: OrmDialect,
  column: SQL,
  vector: number[],
  metric: VectorMetric = 'cosine'
): SQL => {
  switch (dialect) {
    case 'postgres':
      return PG_DISTANCES[metric](column, vector);
    case 'sqlite':
      return sql`${sql.raw(SQLITE_VECTOR_FUNCTIONS[metric])}(${column}, ${JSON.stringify(vector)})`;
    default:
      throw new VectorSearchNotSupportedError(dialect);
  }
};

/**
 * Reads a `$nearest` sort operand: a vector, or `{ vector, metric }`.
 *
 * @example { embedding: { $nearest: [0.1, 0.2] } }
 * @example { embedding: { $nearest: { vector: [0.1, 0.2], metric: 'l2' } } }
 */
export const toNearestOperand = (value: unknown): { vector: number[]; metric: VectorMetric } => {
  if (Array.isArray(value) || typeof value === 'string') {
    return { vector: toVector(value), metric: 'cosine' };
  }

  if (value && typeof value === 'object' && 'vector' in value) {
    const { vector, metric } = value as { vector: unknown; metric?: unknown };
    return { vector: toVector(vector), metric: toMetric(metric) };
  }

  throw new InvalidVectorError('$nearest expects a vector, or { vector, metric }');
};

/**
 * Reads a `$near` filter operand: the rows closer than `distance` to `vector`.
 *
 * @example { embedding: { $near: { vector: [0.1, 0.2], distance: 0.3, metric: 'cosine' } } }
 */
export const toNearOperand = (
  value: unknown
): { vector: number[]; metric: VectorMetric; distance: number } => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidVectorError('$near expects { vector, distance, metric? }');
  }

  const { vector, distance, metric } = value as Record<string, unknown>;
  const maxDistance = typeof distance === 'string' ? Number(distance) : distance;

  if (typeof maxDistance !== 'number' || !Number.isFinite(maxDistance)) {
    throw new InvalidVectorError('$near expects a finite number as `distance`');
  }

  return { vector: toVector(vector), metric: toMetric(metric), distance: maxDistance };
};

/** Checks a query vector against the attribute's dimensions, for a clear error */
export const assertDimensions = (vector: number[], dimensions: unknown, attributeName: string) => {
  if (typeof dimensions === 'number' && vector.length !== dimensions) {
    throw new InvalidVectorError(
      `The vector for "${attributeName}" has ${vector.length} dimensions, expected ${dimensions}`
    );
  }
};
