---
title: Vectors
description: The vector attribute type, how vectors are stored per database, and nearest-neighbour queries.
status: draft
review_notes:
  - New feature; needs a maintainer review.
---

## Purpose

A `vector` attribute stores an embedding: a fixed-length array of numbers. Queries can rank entries by their distance to a vector, or keep the entries within a distance of it. This is the base for semantic search and recommendations.

## Declaring a vector attribute

```json
{
  "attributes": {
    "embedding": {
      "type": "vector",
      "dimensions": 1536,
      "vectorIndex": { "method": "hnsw", "metric": "cosine" }
    }
  }
}
```

- `dimensions` is required. Every value must have exactly this length. The entity validator and the Content API schemas check it.
- `vectorIndex` is optional. It builds an approximate nearest-neighbour index on postgres. `method` is `hnsw` (default) or `ivfflat`. `metric` is the metric the queries will use, since an index only serves its own metric.

The type is declared in `@strapi/types` (`Schema.Attribute.Vector`). The Content-Type Builder API accepts it. The Content Manager does not edit vectors: they are not listable, sortable or filterable in the admin, and the edit view shows the field as not supported. Write vectors from code, for example in a lifecycle or a service that calls an embedding model.

## Storage

| Client     | Column                                                         | Nearest-neighbour queries                                          |
| ---------- | -------------------------------------------------------------- | ------------------------------------------------------------------ |
| `postgres` | `vector(n)` ([pgvector](https://github.com/pgvector/pgvector)) | pgvector operators, with an optional HNSW or IVFFlat index         |
| `sqlite`   | JSON text                                                      | SQL functions that Strapi registers on the connection (exact scan) |
| `mysql`    | `json`                                                         | Not supported: queries throw `VectorSearchNotSupportedError`       |

On postgres, schema sync runs `CREATE EXTENSION IF NOT EXISTS vector` when a model has a vector attribute. The database role needs the right to create the extension, unless an administrator already created it. The index name contains the method and the metric, so changing either one replaces the index at the next sync.

The vector field ([`src/fields/vector.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/fields/vector.ts)) writes the JSON text of the array, which is also pgvector's input format, and reads back an array of numbers on every client.

## Querying

The metrics are `cosine` (cosine distance, the default), `l2` (Euclidean distance), `innerProduct` (the negative inner product) and `l1` (taxicab distance). For every metric, a smaller value means closer, as in pgvector.

Order by distance with `$nearest`, closest first:

```ts
const similar = await strapi.documents('api::article.article').findMany({
  sort: { embedding: { $nearest: queryEmbedding } },
  filters: { embedding: { $notNull: true } },
  limit: 5,
});

// another metric
await strapi.db.query('api::article.article').findMany({
  orderBy: { embedding: { $nearest: { vector: queryEmbedding, metric: 'l2' } } },
  limit: 5,
});
```

Keep the entries within a distance with the `$near` filter:

```ts
await strapi.documents('api::article.article').findMany({
  filters: { embedding: { $near: { vector: queryEmbedding, distance: 0.3, metric: 'cosine' } } },
});
```

Rows whose vector is null have no distance: `$near` never matches them, and where `$nearest` sorts them depends on the database. Filter them out with `$notNull`.

The distance SQL is built in [`src/query/helpers/vector.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/query/helpers/vector.ts): `<=>`, `<->`, `<#>` and `<+>` on postgres, and `strapi_vector_cosine_distance`, `strapi_vector_l2_distance`, `strapi_vector_inner_product` and `strapi_vector_l1_distance` on SQLite ([`src/dialects/sqlite/vector-functions.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/dialects/sqlite/vector-functions.ts)). The query vector is always a bound parameter, and its length is checked against `dimensions`.

With Drizzle, the generated tables map a vector attribute to Drizzle's `vector` column on postgres, so Drizzle's own helpers work:

```ts
import { cosineDistance } from 'drizzle-orm';

const articles = strapi.db.drizzleSchema.models['api::article.article'];
await strapi.db.drizzle
  .select({ id: articles.id, distance: cosineDistance(articles.embedding, queryEmbedding) })
  .from(articles)
  .orderBy(cosineDistance(articles.embedding, queryEmbedding))
  .limit(5);
```

## Related

- [Connection and SQL](./06-connection.md)
- [Schema sync](../../../architecture/07-schema-sync.md)
