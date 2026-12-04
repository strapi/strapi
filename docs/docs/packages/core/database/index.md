---
title: '@strapi/database'
sidebar_label: 'database'
description: 'Database layer on top of Drizzle ORM and the native drivers: model metadata, schema sync, migrations, queries, relations, lifecycles, transactions and vectors.'
package: '@strapi/database'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
  - Updated for the move from Knex to Drizzle ORM.
---

## Purpose

`@strapi/database` is the database layer of the server. It renders SQL with Drizzle ORM, runs it on the native drivers (`pg`, `mysql2`, `better-sqlite3`), and turns content type schemas into tables, columns and join tables. It keeps the database schema in sync with the application, and it runs queries, relation writes, migrations, lifecycles and transactions. It runs on the server only.

`@strapi/core` creates one `Database` instance and exposes it as `strapi.db`. The Document Service and the core services read and write data through it. Application developers use `strapi.db.query(uid)`, `strapi.db.transaction` and the `Event` type of lifecycles. The package README says it is meant to be used inside Strapi only.

## Key concepts

### The `Database` class

`Database` in [`src/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/index.ts) owns the connection, the dialect and the providers listed below. The constructor builds them. `init({ models })` loads the models into the metadata and validates them. `@strapi/core` calls `init` and then `schema.sync()` during `bootstrap()`. See [Server lifecycle](../../../architecture/02-server-lifecycle.md).

### Connection and SQL

`db.connection` is a `Connection`: the pool of the client's native driver, with `execute(query)` for statements built with Drizzle's `sql` template. `db.execute()` runs a statement on the current transaction, and `db.drizzle` and `db.tables` give typed Drizzle queries on tables generated from the models. Read [Connection and SQL](./06-connection.md).

### Dialects

A `Dialect` class per client hides the differences between databases. The clients are `sqlite`, `postgres` and `mysql`. Each dialect has a schema inspector that reads the current database schema. The `mysql` dialect also serves MariaDB. Code: [`src/dialects`](https://github.com/strapi/strapi/tree/develop/packages/core/database/src/dialects).

### Metadata

`Metadata` is a map from a model UID to its `Meta`. `loadModels` builds the table names, the column-to-attribute map and the relations from the models. Every relation that declares a `target` must point to a loaded model, on the inverse (`mappedBy`) side too. Otherwise `loadModels` throws `Error on attribute <attribute> in model <name>(<uid>): Metadata for "<target>" not found`, and Strapi fails to boot. An inverse side stores nothing itself: it reads the join column or join table of the owner on the target that points back to it with `inversedBy`. If no relation on the target points back with `inversedBy: <attribute>`, `loadModels` throws `Error on attribute <attribute> in model <name>(<uid>): mappedBy attribute <mappedBy> in <target> must be a relation to <uid> with inversedBy "<attribute>"`. The `mappedBy` name only picks which attribute on the target is checked first and appears in the error; whether the app loads does not depend on it, so an owner that points back under another name still loads. `@strapi/core` builds the models from content types and components with `transformContentTypesToModels`. The database never reads content type files itself. Code: [`src/metadata`](https://github.com/strapi/strapi/tree/develop/packages/core/database/src/metadata).

### Schema sync

`db.schema.sync()` converts the metadata into a schema and compares it with the stored one. It runs pending migrations first. If the schema hash changed, `syncSchema` makes a three-way diff of the database schema, the previously stored schema and the new schema, and applies it through the schema builder. The stored copy lives in the `strapi_database_schema` table. Read [Schema sync](../../../architecture/07-schema-sync.md) for the full flow. Code: [`src/schema`](https://github.com/strapi/strapi/tree/develop/packages/core/database/src/schema).

### Entity manager, repositories and query builder

`db.query(uid)` returns a repository with `findOne`, `findMany`, `create`, `update`, `delete`, `count` and relation helpers. The entity manager implements them and delegates to the query builder, which builds SQL for filters, populate, ordering and search with Drizzle's `sql` template. Repositories work at the row level. The Document Service adds draft and publish and locale logic on top. See [Document write path](../../../architecture/05-document-write-path.md). Code: [`src/entity-manager`](https://github.com/strapi/strapi/tree/develop/packages/core/database/src/entity-manager) and [`src/query`](https://github.com/strapi/strapi/tree/develop/packages/core/database/src/query).

### Relations

The entity manager writes relations into join tables and keeps their order. Polymorphic relations store the target type next to the target id, in inline columns or in the join table. Read [Polymorphic relations](./01-relations/polymorphic-relations.md) and [Reordering](./01-relations/reordering.md).

### Transactions

`db.transaction(callback)` runs the callback in a transaction on a connection held out of the pool. It stores the transaction in an async context (`transactionCtx`), so queries inside the callback use it without an explicit argument. Nested calls reuse the outer transaction. Read [Transactions](./02-transactions.md).

### Vectors

The `vector` attribute type stores embeddings: `vector(n)` with pgvector on postgres, JSON on sqlite and mysql. `$nearest` orders by distance and `$near` filters by distance, on postgres and sqlite. Read [Vectors](./07-vectors.md).

### Migrations

Two providers run migrations: the user provider for files in `database/migrations` of the application, and the internal provider for the migrations in `src/migrations/internal-migrations`. Each provider records the names it ran in its own table, `strapi_migrations` for user migrations and `strapi_migrations_internal` for internal ones. Read [Migrations](./03-migrations.md).

### Lifecycles

`db.lifecycles` runs subscribers around each query with an `Event` (`action`, `model`, `params`, `state`, `result`). Two subscribers exist by default: one sets timestamps, and one calls the `lifecycles` functions of a model. Read [Lifecycles](./04-lifecycles.md).

### Query scopes

`db.unstable_scopes` holds query scopes. The API is unstable. A scope returns a `where` condition per model, and the query builder ANDs it into most queries and joins to model tables. Read [Query scopes](./05-query-scopes.md).

### Repairs

`db.repair` holds two data repair operations, `removeOrphanMorphType` and `processUnidirectionalJoinTables`. `@strapi/core` runs them during `bootstrap()` after a schema sync. Code: [`src/repairs`](https://github.com/strapi/strapi/tree/develop/packages/core/database/src/repairs).

## Related

- [Connection and SQL](./06-connection.md): drivers, transactions, and the Drizzle API.
- [Vectors](./07-vectors.md): the vector attribute and nearest-neighbour queries.
- [Schema sync](../../../architecture/07-schema-sync.md): how content types become tables at boot.
- [Document write path](../../../architecture/05-document-write-path.md): how the Document Service calls this package.
- [Server lifecycle](../../../architecture/02-server-lifecycle.md): where `init` and `sync` run.
- [Glossary](../../../architecture/11-glossary.md): naming traps for lifecycles and hooks.
- [`@strapi/core`](../core/index.md): creates `strapi.db` and runs the repairs.
- [`@strapi/utils`](../utils/index.md): shared helpers and errors that this package uses.
