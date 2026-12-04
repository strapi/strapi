/**
 * SQLite has no vector type. Strapi stores vectors as JSON arrays of numbers and registers these
 * SQL functions on each connection, so ranking by distance runs in the database, with the same
 * semantics as pgvector's operators:
 *
 * - `strapi_vector_cosine_distance(a, b)`: `1 - cos(a, b)` (pgvector `<=>`)
 * - `strapi_vector_l2_distance(a, b)`: euclidean distance (pgvector `<->`)
 * - `strapi_vector_inner_product(a, b)`: negative inner product (pgvector `<#>`)
 * - `strapi_vector_l1_distance(a, b)`: taxicab distance (pgvector `<+>`)
 *
 * This is an exact (brute force) search: fine for thousands of rows, not for millions.
 */

type Vector = number[];

const cache = new Map<string, Vector>();
const CACHE_LIMIT = 64;

const parse = (value: unknown): Vector | null => {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value !== 'string') {
    if (Buffer.isBuffer(value)) {
      return parse(value.toString('utf8'));
    }
    return null;
  }

  // the query vector is the same for every row: parse it once
  const cached = cache.get(value);
  if (cached) {
    return cached;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) {
    return null;
  }

  const vector = parsed.map(Number);
  if (value.length < 64 * 1024) {
    if (cache.size >= CACHE_LIMIT) {
      cache.delete(cache.keys().next().value as string);
    }
    cache.set(value, vector);
  }

  return vector;
};

const binary =
  (compute: (a: Vector, b: Vector) => number) =>
  (left: unknown, right: unknown): number | null => {
    const a = parse(left);
    const b = parse(right);

    if (!a || !b) {
      return null;
    }

    if (a.length !== b.length) {
      throw new Error(`Vectors have different dimensions (${a.length} and ${b.length})`);
    }

    return compute(a, b);
  };

export const cosineDistance = binary((a, b) => {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA === 0 || normB === 0) {
    return NaN;
  }

  return 1 - dot / (Math.sqrt(normA) * Math.sqrt(normB));
});

export const l2Distance = binary((a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
});

export const innerProduct = binary((a, b) => {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
  }
  return -dot;
});

export const l1Distance = binary((a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum;
});

export const SQLITE_VECTOR_FUNCTIONS = {
  cosine: 'strapi_vector_cosine_distance',
  l2: 'strapi_vector_l2_distance',
  innerProduct: 'strapi_vector_inner_product',
  l1: 'strapi_vector_l1_distance',
} as const;

interface FunctionRegistry {
  function(
    name: string,
    options: { deterministic?: boolean },
    fn: (...args: unknown[]) => unknown
  ): unknown;
}

export const registerVectorFunctions = (native: unknown) => {
  const database = native as Partial<FunctionRegistry>;
  if (typeof database?.function !== 'function') {
    return;
  }

  const options = { deterministic: true };
  database.function(SQLITE_VECTOR_FUNCTIONS.cosine, options, cosineDistance as any);
  database.function(SQLITE_VECTOR_FUNCTIONS.l2, options, l2Distance as any);
  database.function(SQLITE_VECTOR_FUNCTIONS.innerProduct, options, innerProduct as any);
  database.function(SQLITE_VECTOR_FUNCTIONS.l1, options, l1Distance as any);
};
