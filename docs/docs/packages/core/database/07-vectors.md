---
title: Vectors
description: The vector attribute type, how vectors are stored per database, and nearest-neighbour queries on the Drizzle engine.
status: draft
review_notes:
  - New feature of the `poc/drizzle-orm` proof of concept; needs a maintainer review.
---

:::caution
This page describes a proof of concept on the `poc/drizzle-orm` branch. Nothing here is released.
:::

## Purpose

A `vector` attribute stores an embedding: a fixed-length array of numbers. Queries can rank entries by their distance to a vector, or keep the entries within a distance of it. This is the base for semantic search and recommendations.

Storage works on both query engines. Nearest-neighbour queries need the Drizzle engine (see [Drizzle ORM](./06-drizzle-orm.md)), which builds them with Drizzle's pgvector helpers.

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

- `dimensions` is required, a positive integer. Every value must have exactly this length. The entity validator and the Content API schemas check it, and schema building fails without it.
- `vectorIndex` is optional. It builds an approximate nearest-neighbour index on Postgres. `method` is `hnsw` (default) or `ivfflat`. `metric` is the metric the queries will use, since an index only serves its own metric.

The type is declared in `@strapi/types` (`Schema.Attribute.Vector`), and the Content-Type Builder API accepts it. The Content Manager does not edit vectors: they are not listable, sortable or filterable in the admin. Write vectors from code, for example in a lifecycle or a service that calls an embedding model.

## Storage

| Client     | Column                                                         | Nearest-neighbour queries (Drizzle engine)                   |
| ---------- | -------------------------------------------------------------- | ------------------------------------------------------------ |
| `postgres` | `vector(n)` ([pgvector](https://github.com/pgvector/pgvector)) | pgvector operators, with an optional HNSW or IVFFlat index   |
| `sqlite`   | JSON text                                                      | SQL functions registered on the connection (exact scan)      |
| `mysql`    | `json`                                                         | Not supported: queries throw `VectorSearchNotSupportedError` |

- `getColumnType` in `src/schema/schema.ts` maps the attribute to a `vector` column with its dimensions, and an index with a `vector` marker when `vectorIndex` is set. The index name contains the method and the metric, so changing either one replaces the index at the next sync.
- `src/orm/tables.ts` declares the column as `vector(n)` on Postgres, as a raw type like the other columns: the vector field already writes pgvector's text form, which Drizzle's own `vector` column would encode a second time. The index becomes `index(...).using(method, column.op('vector_<metric>_ops'))`. The other dialects skip the index.
- On Postgres, schema sync runs `CREATE EXTENSION IF NOT EXISTS vector` before applying DDL when a table has a vector column. The database role needs the right to create the extension, unless an administrator already created it.
- The vector field (`src/fields/vector.ts`) writes the JSON text of the array, which is also pgvector's input format, and reads back an array of numbers on every client. Malformed values throw `InvalidVectorError`, which the document service answers with a 400.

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

Rows whose vector is null have no distance: `$near` never matches them, and where `$nearest` sorts them depends on the database (first on SQLite, last on Postgres). Filter them out with `$notNull`.

### How the Drizzle engine builds them

`src/orm/query/vector.ts` builds the distance:

- Postgres: Drizzle's `cosineDistance`, `l2Distance`, `innerProduct` and `l1Distance` (`<=>`, `<->`, `<#>`, `<+>`).
- SQLite: `strapi_vector_cosine_distance`, `strapi_vector_l2_distance`, `strapi_vector_inner_product` and `strapi_vector_l1_distance`, registered on the better-sqlite3 connection by `src/dialects/sqlite/vector-functions.ts`.

The query vector is always a bound parameter, and its length is checked against `dimensions`.

- `$near` (`src/orm/query/where.ts`) is an RQB `RAW` filter: `distance <= :distance`.
- `$nearest` (`toRqbOrderBy` in `src/orm/query/find.ts`): RQB's order object only accepts columns and relations, so a sort with a distance switches to RQB's callback form. A distance can be combined with column sorts, but not with a sort on a relation, and it cannot be reached through a relation.

### On the Knex engine

The Knex query helpers do not build distances. `$near` and `$nearest` throw an `InvalidVectorError` that names the Drizzle engine setting.

## Testing

`src/orm/__tests__/vector.test.ts` covers values, operands, the Postgres SQL, the SQLite functions, the schema and Drizzle columns, and storage and search on both engines (SQLite). With `ORM_TEST_POSTGRES` set to a JSON connection config of a pgvector server (for example the `pgvector/pgvector:pg16` image), it also checks the column type, the HNSW index, that a second sync changes nothing, and search with every metric.

## Related

- [Drizzle ORM](./06-drizzle-orm.md)
