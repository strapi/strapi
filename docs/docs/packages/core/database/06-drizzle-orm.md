---
title: Drizzle ORM (proof of concept)
description: Design for running Strapi's database layer on the Drizzle ORM
status: draft
---

:::caution
This page describes a proof of concept on the `poc/drizzle-orm` branch. Nothing here is released.
:::

## Goal

Replace Knex with the Drizzle ORM inside `@strapi/database`. This is the ORM, not only Drizzle's
query builder. The work also adds vector attributes, which Drizzle supports natively.

These rules apply throughout:

- `strapi.db.query()`, the entity manager, the Document Service and the lifecycle API keep their
  current public shape. Users and plugins don't see Drizzle.
- Drizzle stays an internal detail. Every Drizzle import is in `@strapi/database`, behind Strapi
  interfaces. Replacing Drizzle later must not be a breaking change.
- Schema sync uses drizzle-kit, behind a Strapi `SchemaSync` interface.

## Prior art: Payload

[Payload](https://github.com/payloadcms/payload) runs on Drizzle in production (`@payloadcms/drizzle`,
`@payloadcms/db-postgres`, `@payloadcms/db-sqlite`, version 3.94, on drizzle-orm 0.45 and
drizzle-kit 0.31). Its design is close to what Strapi needs, so this POC borrows from it.

| Concern             | Payload                                                                                                                                                                                                                                      | Strapi POC                                                                                                                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema source       | Collection config goes to a **raw schema** (`rawTables`, `rawRelations`, plain JSON). Drizzle tables and `relations()` are then built from it in a separate step (`buildRawSchema` then `buildDrizzleRelations`).                            | The same two stages. Strapi metadata becomes a dialect-neutral raw schema, then Drizzle tables and `defineRelations`. The raw schema is the swap boundary: a different ORM only needs a new second stage. |
| Change detection    | `dequal` the previous raw schema against the new one, and skip drizzle-kit when nothing changed.                                                                                                                                             | Same. The raw schema hash replaces today's `strapi_database_schema` diff.                                                                                                                                 |
| Sync                | Dev: drizzle-kit `pushSchema`, prompting on data loss. Prod: generated migrations.                                                                                                                                                           | `SchemaSync` interface with a drizzle-kit implementation. Data-loss warnings go through Strapi's existing `forceMigration` / logger flow.                                                                 |
| Reads               | `db.query[table].findMany({ with })` built from the field tree (`buildFindManyArgs`). When filters or sorts need joins, it first runs a `selectDistinct` to get the ordered ids, then `findMany` with `inArray(id, ids)` and re-sorts in JS. | Same two-phase plan for `findMany` with relational where or sort. A plain `findMany` goes straight to the RQB.                                                                                            |
| Ordered relations   | No `through`. The `_rels` table is a `many` relation with `orderBy: order`, and the target is nested as a `one`.                                                                                                                             | The same for `*_lnk` tables with `*_ord` columns. RQB v2 `through` can't order by link columns.                                                                                                           |
| Writes              | `upsertRow`: insert or update the main row with `.returning()`, then delete-and-insert child rows (locales, arrays, blocks, rels).                                                                                                           | Entity manager: main row through `.returning()` (`$returningId()` on MySQL), then link and component rows. This keeps Strapi's existing relation and order semantics.                                     |
| Transactions        | `beginTransaction` "lifts" a `db.transaction()` callback into a session keyed by id. Operations look it up from `req.transactionID`.                                                                                                         | The same lift, keyed by Strapi's existing AsyncLocalStorage transaction context, so `strapi.db.transaction()` keeps working without passing `trx` around.                                                 |
| SQLite transactions | Uses `@libsql/client`. **Transactions are off by default** (`defaultBeginTransaction()` returns `null`).                                                                                                                                     | Not acceptable: the Document Service relies on transactions. See below.                                                                                                                                   |
| Driver isolation    | Re-exports `drizzle-orm/*` through its own package (`@payloadcms/db-sqlite/drizzle`) so user code shares one copy.                                                                                                                           | Not re-exported. Drizzle is private to `@strapi/database`.                                                                                                                                                |

## Spike results (drizzle-orm and drizzle-kit 1.0.0-rc.5)

| Check                                                   | SQLite                                                                | Postgres 16 + pgvector           | MySQL 8.4                                               |
| ------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------- |
| `pushSchema` creates the schema                         | yes (needs a small client adapter)                                    | yes (takes the Drizzle instance) | yes (needs a `{ query }` adapter and the database name) |
| Re-push of an unchanged schema emits no statements      | yes                                                                   | yes                              | yes                                                     |
| Async transaction rolls back after an `await`           | **better-sqlite3 driver: no**. libsql: yes. Strapi proxy driver: yes. | yes                              | yes                                                     |
| Savepoint rollback in a nested transaction              | better-sqlite3 driver: no. libsql and Strapi proxy: yes.              | yes                              | yes                                                     |
| A write outside an open transaction                     | libsql: `SQLITE_BUSY`. Strapi proxy: waits, then commits.             | own connection                   | own connection                                          |
| RQB v2 populate through a link table ordered by `*_ord` | yes                                                                   | yes                              | yes                                                     |
| Vector column, HNSW index, `cosineDistance` ordering    | n/a (Strapi SQL functions)                                            | yes                              | n/a                                                     |

### SQLite driver

Drizzle's `better-sqlite3` and `node-sqlite` drivers only support synchronous transaction
callbacks. An async callback commits at its first `await`, and a later throw doesn't roll anything
back. libsql has real async transactions, but it opens a second connection for each one. Writes
outside the transaction then fail with `SQLITE_BUSY`, and a `busy_timeout` would block the event
loop, because local libsql is synchronous underneath.

The POC therefore runs Drizzle's async **`sqlite-proxy`** driver over a single better-sqlite3
connection that Strapi owns:

- A connection lock admits one holder at a time.
- The open transaction holds the lock for its whole life. Its queries are recognised through
  AsyncLocalStorage and pass straight through.
- Every other query waits for the lock. This is the behaviour Strapi had with a one-connection Knex
  pool.
- Savepoints come from the proxy driver's async `tx.transaction()`.

## Package layout

```
packages/core/database/src/
  schema/
    raw/              # metadata -> RawSchema (tables, columns, indexes, fks, relations); no Drizzle imports
    drizzle/          # RawSchema -> drizzle tables + defineRelations, per dialect
    sync/             # SchemaSync interface; drizzle-kit implementation (push, generate, hints)
  connection/         # Strapi-owned connections; sqlite proxy driver + lock
  transaction/        # lifted transactions bound to AsyncLocalStorage
  query/              # Strapi query params -> RQB findMany args / where / orderBy; two-phase plan
  entity-manager/     # create/update/delete via insert/update/delete().returning(); links; components
  fields/             # toDB / fromDB, including vector
```

Only `schema/drizzle`, `schema/sync`, `connection`, `transaction` and the query and entity-manager
executors import `drizzle-orm` or `drizzle-kit`.

## Open questions

- Adopting existing databases. Knex-created column types (`varchar(255)`, `datetime`,
  `timestamp(6)`, `bigint unsigned`) must map to Drizzle columns with the same names and types.
  Otherwise the first push rewrites tables. The raw schema must reproduce Knex's DDL exactly, and a
  test should push against a database created by the current release.
- drizzle-kit rename hints. Strapi can't answer interactive prompts on boot. Unresolved renames must
  fail with a clear error, or resolve to create-and-drop when `forceMigration` is set.
- `strapi.db.connection`. It is a Knex instance today, and some plugins and user code use it. The POC
  will expose a deprecated compatibility shim or drop it. This needs a decision before a release.
- Drizzle 1.0 is still a release candidate.
