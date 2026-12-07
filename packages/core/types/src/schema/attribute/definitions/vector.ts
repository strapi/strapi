import type { Intersect } from '../../../utils';
import type { Attribute } from '../..';

/**
 * Metric used to compare vectors, in nearest-neighbour queries and vector indexes.
 *
 * - `cosine`: cosine distance (`1 - cosine similarity`)
 * - `l2`: Euclidean distance
 * - `innerProduct`: negative inner product (smaller is closer, as with the other metrics)
 * - `l1`: taxicab distance
 */
export type VectorMetric = 'cosine' | 'l2' | 'innerProduct' | 'l1';

export interface VectorProperties {
  /**
   * Number of dimensions of the stored vectors. Every value must have exactly this length.
   */
  dimensions: number;

  /**
   * Builds an approximate nearest-neighbour index on the column (postgres with pgvector only).
   * Without it, nearest-neighbour queries scan the table, which is exact.
   */
  vectorIndex?: {
    /** @default 'hnsw' */
    method?: 'hnsw' | 'ivfflat';
    /** The metric queries will use: an index only serves queries with its own metric. @default 'cosine' */
    metric?: VectorMetric;
  };
}

/**
 * Represents a vector (embedding) Strapi attribute along with its options.
 *
 * Stored as a `vector(n)` column on postgres (requires the pgvector extension), and as JSON on
 * sqlite and mysql. Nearest-neighbour search is available on postgres and sqlite.
 */
export type Vector = Intersect<
  [
    Attribute.OfType<'vector'>,
    VectorProperties,
    // Options
    Attribute.ConfigurableOption,
    Attribute.PrivateOption,
    Attribute.RequiredOption,
    Attribute.WritableOption,
    Attribute.VisibleOption,
  ]
>;

export type VectorValue = number[];

export type GetVectorValue<T extends Attribute.Attribute> = T extends Vector ? VectorValue : never;
