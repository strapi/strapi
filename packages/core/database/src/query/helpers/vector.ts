import { sql, type SQL } from 'drizzle-orm';

import { toVector } from '../../fields/vector';
import { SQLITE_VECTOR_FUNCTIONS } from '../../dialects/sqlite/vector-functions';
import type { ClientName } from '../sql-builder';
import { InvalidVectorError } from '../../errors';

export type VectorMetric = 'cosine' | 'l2' | 'innerProduct' | 'l1';

export const VECTOR_METRICS: readonly VectorMetric[] = ['cosine', 'l2', 'innerProduct', 'l1'];

/** pgvector distance operators. `<#>` is the negative inner product: smaller is closer. */
const PG_OPERATORS: Record<VectorMetric, string> = {
  cosine: '<=>',
  l2: '<->',
  innerProduct: '<#>',
  l1: '<+>',
};

export class VectorSearchNotSupportedError extends Error {
  constructor(client: string) {
    super(
      `Vector search is not supported on ${client}. Vectors can be stored, but nearest-neighbour queries need postgres (with pgvector) or sqlite.`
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

/**
 * The distance between a vector column and a vector, smaller meaning closer for every metric.
 * The vector is a bound parameter.
 */
export const vectorDistance = (
  client: ClientName,
  column: SQL,
  vector: unknown,
  metric: VectorMetric = 'cosine'
): SQL => {
  const text = JSON.stringify(toVector(vector));

  switch (client) {
    case 'postgres':
      return sql`(${column} ${sql.raw(PG_OPERATORS[metric])} ${text}::vector)`;
    case 'sqlite':
      return sql`${sql.raw(SQLITE_VECTOR_FUNCTIONS[metric])}(${column}, ${text})`;
    default:
      throw new VectorSearchNotSupportedError(client);
  }
};

/**
 * Reads a nearest-neighbour operand: a vector, or `{ vector, metric }`.
 *
 * @example { $nearest: [0.1, 0.2] }
 * @example { $nearest: { vector: [0.1, 0.2], metric: 'l2' } }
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
 * @example { $near: { vector: [0.1, 0.2], distance: 0.3, metric: 'cosine' } }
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
