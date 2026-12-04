---
title: Connection and SQL
description: How @strapi/database connects to the database, runs SQL rendered by Drizzle, and exposes typed Drizzle queries.
status: draft
review_notes:
  - Written with the move from Knex to Drizzle; needs a maintainer review.
---

## Purpose

`@strapi/database` does not use a query builder library to talk to the database. It renders SQL with [Drizzle ORM](https://orm.drizzle.team) and runs it on the native driver of the client. This page describes that layer: the connection, the transactions, how statements are built, and the Drizzle API exposed to application code.

## Drivers

`Connection` in [`src/connection`](https://github.com/strapi/strapi/tree/develop/packages/core/database/src/connection) opens one driver per client:

| Client     | Driver           | Pool                                                                         |
| ---------- | ---------------- | ---------------------------------------------------------------------------- |
| `postgres` | `pg`             | `pg.Pool` (`pool.min`, `pool.max`, `idleTimeoutMillis`, acquire timeout)     |
| `mysql`    | `mysql2`         | `mysql2` pool (`pool.max`, `idleTimeoutMillis`, acquire timeout)             |
| `sqlite`   | `better-sqlite3` | One connection, used by one statement or transaction at a time (a FIFO lock) |

The drivers are optional peer dependencies of the package: an application installs the one it uses. `pool.afterCreate` still receives each new native connection (a `pg` client, a `mysql2` connection or the `better-sqlite3` database).

Statements are Drizzle `SQL` objects, or plain strings. `Connection#execute(query)` renders the statement with the Drizzle dialect of the client (`PgDialect`, `MySqlDialect`, `SQLiteSyncDialect`), runs it on the driver and returns `{ rows, affectedRows, insertId }`. Running the rendered SQL on the driver, instead of through Drizzle's sessions, keeps the values the drivers return: dates, the postgres type parsers that the dialect sets (`date` as text, `numeric` as numbers, `jsonb` as text) and the mysql type casts.

Each statement emits a `query` event on `strapi.db.connection` with `{ sql, bindings }`, and is logged by the `strapi::database::sql` debug namespace.

### Query timeouts

`settings.queryTimeout` applies to the query builder's `execute()`. On postgres the driver cancels the statement with `pg_cancel_backend`, on mysql with `KILL QUERY`. SQLite runs statements synchronously and has no timeout.

## Transactions

`Connection#transaction()` takes a connection out of the pool and runs `BEGIN` on it. The returned `Transaction` ([`src/connection/transaction.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/connection/transaction.ts)) runs its statements on that connection until `commit()` or `rollback()` returns it to the pool. `savepoint()` opens a `SAVEPOINT` on the same connection and returns a nested `Transaction` that ends with `RELEASE SAVEPOINT` or `ROLLBACK TO SAVEPOINT`.

The transactions are managed by hand rather than with Drizzle's `transaction()`, because Drizzle's better-sqlite3 transactions only accept synchronous callbacks, and Strapi's are async. On SQLite, a transaction holds the connection lock until it ends: other statements wait for it, as they did with Knex's one-connection pool.

`strapi.db.transaction()` and the async context on top of it are described in [Transactions](./02-transactions.md).

## Building statements

Strapi builds its own statements from the query builder state, with Drizzle's `sql` template:

- [`src/query/sql-builder.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/query/sql-builder.ts) renders `select`, `insert`, `update`, `delete` and `truncate` statements from the parts collected by the query builder.
- [`src/query/helpers/where.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/query/helpers/where.ts) turns a processed `where` object into a condition.
- [`src/schema/ddl.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/schema/ddl.ts) renders the DDL of schema sync. Column types and defaults are the ones Knex created for the same column definitions, so databases created before the move from Knex do not show a schema change. SQLite cannot alter a column: the builder rebuilds the table (create, copy, drop, rename) and keeps the indexes that Strapi does not manage.

Values are always bound parameters: `sql` interpolates them as placeholders. Identifiers go through `sql.identifier()`. `raw(text, bindings)` in [`src/utils/sql.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/utils/sql.ts) reads Knex-style `??` (identifier) and `?` (value) placeholders, for the inspector queries and for `qb.raw()`.

## API for application code

| API                               | What it does                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------- |
| `strapi.db.execute(query)`        | Runs a statement on the transaction of the async context, or on the pool.         |
| `strapi.db.table(name)`           | The quoted table name, qualified with the postgres schema when one is configured. |
| `strapi.db.hasTable(name, trx?)`  | Whether a table exists.                                                           |
| `strapi.db.hasColumn(t, c, trx?)` | Whether a column exists.                                                          |
| `strapi.db.drizzle`               | The Drizzle database bound to the current transaction or the pool.                |
| `strapi.db.tables`                | Drizzle tables generated from the models, by table name.                          |
| `strapi.db.drizzleSchema.models`  | The same tables, by model uid.                                                    |
| `sql` (exported by the package)   | Drizzle's `sql` template tag.                                                     |
| `raw` (exported by the package)   | A `SQL` from Knex-style `??` / `?` placeholders.                                  |

The Drizzle tables are generated from the metadata ([`src/drizzle`](https://github.com/strapi/strapi/tree/develop/packages/core/database/src/drizzle)). On model tables the columns are keyed by attribute name:

```ts
import { eq } from 'drizzle-orm';

const articles = strapi.db.drizzleSchema.models['api::article.article'];

const rows = await strapi.db.drizzle
  .select({ id: articles.id, title: articles.title })
  .from(articles)
  .where(eq(articles.locale, 'en'));
```

Queries through `strapi.db.drizzle` bypass the lifecycles, the query scopes and draft and publish. Use `strapi.documents()` or `strapi.db.query()` for content, and Drizzle for the queries those cannot express.

## What changed from Knex

- `strapi.db.connection` is a `Connection`, not a Knex instance. `strapi.db.getConnection()` and `strapi.db.getSchemaConnection()` were removed; use `strapi.db.execute()`, `strapi.db.table()`, `strapi.db.hasTable()` and the query builder.
- `QueryBuilder#getKnexQuery()` was replaced by `getSQL()` (a parenthesized subquery) and `toSQL()`.
- Migrations receive a `Transaction` instead of a Knex transaction.
- The pool timeout diagnostics and Knex warning logs were specific to Knex and were removed. `settings.poolTimeoutDiagnostics` is ignored.

## Related

- [Transactions](./02-transactions.md)
- [Migrations](./03-migrations.md)
- [Vectors](./07-vectors.md)
- [Schema sync](../../../architecture/07-schema-sync.md)
