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

| Concern             | Payload                                                                                                                                                                                                                                      | Strapi POC                                                                                                                                                                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Schema source       | Collection config goes to a **raw schema** (`rawTables`, `rawRelations`, plain JSON). Drizzle tables and `relations()` are then built from it in a separate step (`buildRawSchema` then `buildDrizzleRelations`).                            | The same two stages. Strapi metadata becomes a dialect-neutral raw schema, then Drizzle tables and `defineRelations`. The raw schema is the swap boundary: a different ORM only needs a new second stage.                                                                                  |
| Change detection    | `dequal` the previous raw schema against the new one, and skip drizzle-kit when nothing changed.                                                                                                                                             | Strapi already stores the last applied schema (`strapi_database_schema`) and its hash. An unchanged hash skips the sync.                                                                                                                                                                   |
| Sync                | Dev: drizzle-kit `pushSchema`, which introspects the database and prompts on data loss. Prod: generated migrations.                                                                                                                          | No push. `pushSchema` introspects every table and drops the ones it doesn't know, which would delete users' own tables. Strapi diffs Drizzle snapshots of the stored and the new schema (`generateDrizzleJson` and `generateMigration`) and runs the SQL. See [Schema sync](#schema-sync). |
| Reads               | `db.query[table].findMany({ with })` built from the field tree (`buildFindManyArgs`). When filters or sorts need joins, it first runs a `selectDistinct` to get the ordered ids, then `findMany` with `inArray(id, ids)` and re-sorts in JS. | Same two-phase plan for `findMany` with relational where or sort. A plain `findMany` goes straight to the RQB.                                                                                                                                                                             |
| Ordered relations   | No `through`. The `_rels` table is a `many` relation with `orderBy: order`, and the target is nested as a `one`.                                                                                                                             | The same for `*_lnk` tables with `*_ord` columns. RQB v2 `through` can't order by link columns.                                                                                                                                                                                            |
| Writes              | `upsertRow`: insert or update the main row with `.returning()`, then delete-and-insert child rows (locales, arrays, blocks, rels).                                                                                                           | Entity manager: main row through `.returning()` (`$returningId()` on MySQL), then link and component rows. This keeps Strapi's existing relation and order semantics.                                                                                                                      |
| Transactions        | `beginTransaction` "lifts" a `db.transaction()` callback into a session keyed by id. Operations look it up from `req.transactionID`.                                                                                                         | The same lift, keyed by Strapi's existing AsyncLocalStorage transaction context, so `strapi.db.transaction()` keeps working without passing `trx` around.                                                                                                                                  |
| SQLite transactions | Uses `@libsql/client`. **Transactions are off by default** (`defaultBeginTransaction()` returns `null`).                                                                                                                                     | Not acceptable: the Document Service relies on transactions. See below.                                                                                                                                                                                                                    |
| Driver isolation    | Re-exports `drizzle-orm/*` through its own package (`@payloadcms/db-sqlite/drizzle`) so user code shares one copy.                                                                                                                           | Not re-exported. Drizzle is private to `@strapi/database`.                                                                                                                                                                                                                                 |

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

## Schema sync

Strapi's existing `Schema` (`src/schema/schema.ts`, built from metadata) is the raw schema. It has
no Drizzle types in it, and it is what Strapi stores after each sync.

- `src/orm/tables.ts` turns a `Schema` into Drizzle tables for one dialect.
- `src/orm/sync.ts` exposes `SchemaSync.plan(from, to)`, which returns the SQL that turns `from`
  into `to`. It is the only code that imports drizzle-kit.
- `db.schema.syncSchema()` plans from the stored schema to the new one and runs the statements.
  Without a stored schema, it reads the existing Strapi tables from the database first.

drizzle-kit is not interactive here. A "rename or create?" question is answered with "create",
because Strapi renames through migrations only. Without `settings.forceMigration`, removed tables,
columns, indexes and foreign keys stay in the target schema, so they are not dropped. This is the
current behaviour.

The stored schema can be behind the database: a rename migration (Content-Type Builder) renames
tables and columns between two syncs. Before planning, `syncSchema()` reconciles the stored schema
with the database ([`src/schema/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/schema/index.ts)):
tables, columns, indexes and foreign keys that no longer exist are taken out, and those that exist
under a name of the new schema are added with their definition from the new schema. The database
only says what exists: the schema inspector does not read back every detail of a definition (the
Postgres inspector loses auto-increment primary keys, for one).

`SchemaSync.plan()` adjusts drizzle-kit's output per dialect ([`src/orm/sync.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/sync.ts)):

| Dialect  | drizzle-kit output                                                                                                                 | Adjustment                                                                                                                                                                                                             |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQLite   | Each table rebuild ends with `PRAGMA foreign_keys=ON`, which turns foreign keys back on for the rest of the update.                | The pragmas are removed. Strapi turns foreign keys off for the whole update (`dialect.startSchemaUpdate()`).                                                                                                           |
| Postgres | A column is dropped before a constraint on it, which Postgres dropped with the column.                                             | Constraint and index drops use `IF EXISTS`.                                                                                                                                                                            |
| MySQL    | The foreign keys of a table created next to an existing table are inline in its `CREATE TABLE`, without `ON DELETE` / `ON UPDATE`. | The actions are added back from the schema.                                                                                                                                                                            |
| MySQL    | Foreign keys and indexes are matched by name only: a retargeted relation's link table keeps them unchanged.                        | Changed ones, and those on a dropped column, are dropped first and created again. A drop of an index MySQL may not have created (the implicit index of a foreign key) is optional: the sync skips it if it is missing. |

### Compatibility with databases created by Knex

The Drizzle tables declare the exact SQL types Knex created, so a database created by an earlier
Strapi needs no change. This was checked by creating a schema with the Knex builder and running
drizzle-kit `pushSchema` against it, on the 46 tables of the API test app and on hand-written
models with every attribute type. All three dialects plan zero statements.

The quirks that needed handling:

| Dialect  | Knex DDL                                                      | Drizzle side                                                                                                  |
| -------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| SQLite   | `varchar(255)`, `datetime`, `float`, `boolean`                | Declared by affinity name (`text(255)`, `numeric`, `real`), which is how drizzle-kit reads SQLite types back. |
| SQLite   | `autoincrement` in lowercase                                  | drizzle-kit only finds `AUTOINCREMENT` in uppercase when it introspects. Not an issue for snapshot diffs.     |
| SQLite   | Defaults quoted (`DEFAULT '0'`)                               | Numeric and boolean defaults passed as strings.                                                               |
| Postgres | `unique()` creates a constraint; `time` ignores its precision | `unique()` constraints; plain `time`.                                                                         |
| MySQL    | `double unsigned` order columns, `tinyint(1)` booleans        | Same types.                                                                                                   |
| MySQL    | An index with the same name as its foreign key                | Not declared: MySQL creates that index for the foreign key, and drizzle-kit ignores it when it introspects.   |

## Read path

[`src/orm/query/find.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/query/find.ts) runs `findMany`, `findOne` and `count` on the relational query API (RQB v2). It takes the params of the Knex query builder and returns the same results. The Drizzle query engine (below) runs it for `db.query()`.

- `where` becomes an RQB filter ([`src/orm/query/where.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/query/where.ts)). Relation filters become RQB relation filters, which Drizzle runs as `EXISTS` subqueries. LIKE and case-insensitive operators are raw SQL, to keep the `LOWER(...)` and `ESCAPE` behaviour of the Knex engine.
- `orderBy` on a relation uses RQB relation ordering. A field reached through a `many` relation is aggregated: `asc(min)` or `desc(max)`.
- `populate` becomes RQB `with`. A relation through a join table loads the join rows, ordered by the join table's order column, then the target behind each row. The result is flattened back into a list of targets. One query loads every relation of every level.
- RQB reads nested relations from JSON. Types that JSON serialises differently than the driver returns them are selected as text inside JSON (`forJsonSelect` in `src/orm/tables.ts`): `bigint` (a JSON number loses precision) and, on MySQL, `time` (six fraction digits).
- MySQL joins at most 61 tables in a statement. Past a budget of 50 tables, the remaining populated relations of a level are loaded by follow-up queries on the ids of the rows.
- Dynamic zones, morphToOne and morphToMany targets live in a table named by a type column. They are loaded after the main query, with one query per type for all the rows of a level.
- A join column whose `on` is a function of the loaded rows (`on({ results })`, like the `localizations` of i18n, which leaves out the rows already loaded) is loaded after the main query too, in one query for all the rows of a level.
- The Knex engine filters a relation through a LEFT JOIN, so an owner without a related row gets a row of NULLs, and a filter that holds on it (`{ parent: { documentId: { $null: true } } }`) keeps the owner. An `EXISTS` never does. The filter is read in SQL's three-valued logic against a row of NULLs; when it holds, the relation filter also keeps the rows without a related row (`EXISTS (...) OR NOT EXISTS (...)`).
- An empty `$and`, `$or` or `$not` is no filter, and empty filters inside a group are left out, as Knex drops empty where groups.
- SQLite and MySQL need a `LIMIT` with an `OFFSET`: an offset without a limit gets the largest safe integer as its limit, as Knex does.
- Ordering by `status` ranks each row like the Knex engine: 0 for a draft without a published version, 1 for a draft newer than its published version, 2 otherwise, with correlated subqueries on the same table (and the same locale when localized). RQB's order object only takes columns and relations, so a status sort, like a vector distance, uses RQB's callback form, and cannot be combined with a sort on a relation.
- `count` loads the matching ids and counts them. A SQL `count(*)` is a follow-up.

[`src/orm/__tests__/find.test.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/__tests__/find.test.ts) runs the same params on both engines over one SQLite file and compares the results. It covers the where operators, relation filters, relation ordering, populate (paths, sort, filters, count, select), components and dynamic zones.

Not supported yet: filters on polymorphic relations.

## Query engine

`settings.engine: 'drizzle'` in the database config, or the `STRAPI_DB_ENGINE=drizzle` environment variable, turns on the Drizzle engine. Knex stays the default for now.

The Knex engine is deprecated in favour of Drizzle and will be removed in Strapi v6, together with direct Knex access (`strapi.db.connection`). On the Knex engine, Strapi logs `KNEX_ENGINE_DEPRECATION` (exported by `@strapi/database`) at startup, when it creates the database.

With the Drizzle engine, `Database.init()` builds the Drizzle tables and relations from the metadata and opens a Drizzle connection ([`src/orm/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/index.ts)). Then:

- `db.query()`, `db.queryBuilder()` and the entity manager run on Drizzle. Strapi's `QueryBuilder` interface is implemented on the ORM ([`src/orm/query/query-builder.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/query/query-builder.ts)):
  - Selects are relational queries, with populate in the same query.
  - `count`, `max` and `min` are relational queries with an aggregate `extras`.
  - Inserts use Drizzle's insert builder. Updates and deletes first select the ids that match the filters, then write by id.
  - `getKnexQuery()` returns the relational query. Drizzle accepts it as a subquery value in another filter.
  - The Knex-only parts of the interface switch a builder to the Knex query builder: `join()`, a non-empty `groupBy()`, `ref()` (a Knex column reference) and a raw select expression made with `qb.raw` (Knex's raw builder). Content releases count releases by status this way. The builder records its calls (`getAlias`, `where`, `select`, `join`, ...) and replays them on a Knex builder, and `getAlias()` gives the aliases Knex will. As a subquery value (the content manager excludes the relations already set this way), the Knex query is compiled into Drizzle SQL. A select (the upload folder tree, the release counts) runs on Knex. A write that uses one of these parts throws.
  - `forUpdate()` locks the rows a select reads before it reads them: the SQL of the RQB query of their ids, with `for update` (Postgres and MySQL; SQLite serialises writers on its single connection). It is the transaction's first read of them, since a plain read first would fix MySQL's snapshot before the lock. The custom order relies on it to give documents created at the same time distinct positions.
  - `runSubQuery()` throws.
- `db.transaction()` and `db.savepoint()` run on Drizzle transactions. [`src/orm/transaction.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/transaction.ts) gives a Drizzle transaction the methods the transaction context calls on a Knex transaction, so the context, its savepoints and its commit hooks are the same on both engines.
- The entity manager's raw Knex statements (order renumbering with `ROW_NUMBER()`, the exclusion of rows of the same document, the highest order per target) are written with Drizzle's `sql` in [`src/orm/relations-sql.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/relations-sql.ts).
- Query scopes and `filters` functions apply to every model a query reads: the root, relation filters, and populated relations.

Migrations run in `db.transaction()` on both engines. Their DDL is Knex code: on the Drizzle engine, the transaction they get is the Knex transaction bridged onto the Drizzle one (see below), so the `db.query()` calls of a migration (the attribute rename handlers of admin and content-manager) run in it too.

Writes serialise plain objects and arrays bound for JSON attributes. The entity manager applies an attribute default (`default: {}`) without `field.toDB`; Knex wrote such a value as JSON, while mysql2's prepared statements write `[object Object]`.

### Knex on the Drizzle engine (deprecated)

`db.connection` stays a Knex instance. Code written for the Knex engine keeps working, and runs on Drizzle's connections ([`src/orm/knex-bridge.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/knex-bridge.ts)):

- The transaction `db.transaction()` hands out is a Knex transaction opened on the connection the Drizzle transaction holds, with the Drizzle database on `trx.db`. Knex queries made with it (`trx(table)`, `.transacting(trx)`, `trx.raw`) run inside the Drizzle transaction. Drizzle sends `BEGIN`, `COMMIT` and `ROLLBACK`; the connection given to Knex skips them. Savepoints are Knex `SAVEPOINT` statements on that connection, so Drizzle queries made through `trx.db` run inside them too.
- On SQLite, Knex's pool uses the Drizzle connection, and Knex queries outside a transaction wait for the connection lock.
- A Knex query passed as a filter value (`{ id: { $in: knex('t').select('id') } }`) is compiled with `toSQL()` into Drizzle SQL.

New code uses `db.query()`, `db.queryBuilder()`, the document service, or `db.drizzle()` (below).

[`src/orm/__tests__/engine.test.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/__tests__/engine.test.ts) runs the same entity manager calls on both engines and compares the results: creates and updates with `connect`, `disconnect`, `set` and positions, `findPage`, `updateMany`, `deleteMany`, a rolled back transaction and a savepoint.

### Moving code off Knex

Knex is removed in Strapi v6, with `db.connection`, `db.getConnection()` and `db.getSchemaConnection()`. Code that needs SQL the entity manager does not cover uses these instead. They run on both engines, so the same code works on the Knex default during v5 and after a switch to Drizzle ([`src/orm/drizzle-access.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/drizzle-access.ts)):

| Method                                         | What it gives                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `db.drizzle(transaction?)`                     | A Drizzle database. Its queries run in the current transaction, or in `transaction`.                                     |
| `db.table(name)`                               | The Drizzle table of a table Strapi manages: a model, link or component table. Columns are keyed by their database name. |
| `db.rows(query, transaction?)`                 | The rows of a raw `sql` query, on every dialect.                                                                         |
| `db.hasTable(name, transaction?)`              | Whether a table exists, read in the transaction.                                                                         |
| `db.insertInBatches(name, rows, transaction?)` | Inserts in batches the dialect accepts.                                                                                  |

`drizzleOrm` (exported by `@strapi/database`) holds Drizzle's operators and `sql`, so plugins need no `drizzle-orm` dependency of their own.

On the Drizzle engine, `db.drizzle()` is the engine's own database, or the current transaction's. On the Knex engine it is a Drizzle proxy database (`sqlite-proxy`, `pg-proxy`, `mysql-proxy`): Drizzle builds the SQL, and it runs on the driver connection of the current Knex transaction, or on one from Knex's pool. Values come back as the driver returns them on both engines: the proxy uses the date parsers of Drizzle's own drivers, so Postgres dates are strings, where a raw Knex read returned `Date` objects.

```ts
import { drizzleOrm } from '@strapi/database';

const { eq, inArray, sql } = drizzleOrm;

// before: strapi.db.getConnection('files_folder_lnk').whereIn('file_id', ids).del().transacting(trx)
const link = strapi.db.table('files_folder_lnk') as any;
await strapi.db.drizzle().delete(link).where(inArray(link.file_id, ids));

// before: knex(table).update({ path: knex.raw('REPLACE(??, ?, ?)', ['path', from, to]) })
const folders = strapi.db.table('upload_folders') as any;
await strapi.db
  .drizzle()
  .update(folders)
  .set({ path: sql`REPLACE(${folders.path}, ${from}, ${to})` })
  .where(eq(folders.id, id));
```

A migration runs in `db.transaction()`, so a migration uses `db.drizzle()` without passing its first argument (the Knex transaction, deprecated).

On the Knex engine, a Drizzle subquery (a `db.drizzle()` select or a `sql` value) is accepted as an `$in` / `$notIn` value of `db.query()` and the query builder. It is compiled with the Drizzle dialect of the client into a Knex raw query.

#### Strapi's own code

Strapi's packages no longer call Knex directly, except for the places listed below. The following code now uses the methods above:

- **Core:** the document service relation utilities (bidirectional, self-referential, unidirectional and inverse morph relations, component join tables, relation cloning, component parents), the publication filter, the table checks at startup and the `draft-publish` migration helpers.
  - The publication filter is exposed to plugins as `strapi.documents.utils.getPublicationFilterCondition()`. The GraphQL association resolver uses it.
  - `buildPublicationFilterWhere` in `@strapi/utils` takes a Knex connection and is deprecated.
- **Admin:** the permission field renames and the `dk` to `da` language migration.
- **Content-Type Builder:** component uid renames.
- **Content Manager:** custom order positions, homepage counts and the configuration field renames.
- **Content Releases:** counts by status.
- **Review Workflows:** stage link updates.
- **Upload:** folder path updates, weekly metrics and the URL migration.
- **Data transfer:** link restores and restore savepoints.

Still on Knex:

- The `5.0.0-discard-drafts` migration, a one-time v4 to v5 upgrade. It is dropped in v6.
- Two subqueries are built with Strapi's query builder and passed back to it as `$in` / `$notIn` values with `getKnexQuery()`: in the upload file service and the Content Manager relations controller. They run on both engines, but `getKnexQuery()` returns a Knex query on the Knex engine, so v6 needs an engine-neutral subquery method on the query builder.

[`src/orm/__tests__/drizzle-access.test.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/__tests__/drizzle-access.test.ts) runs the same queries on both engines and the three dialects: selects with joins, updates with raw expressions, deletes, inserts in batches, a rolled back transaction, a lifted transaction and a savepoint.

### Known gaps

- Code that uses `db.connection` (Knex) outside a transaction runs on Knex's own pool on Postgres and MySQL. It works, but does not see the writes of a Drizzle transaction that has not committed yet, as with the Knex engine.
- On SQLite, a Knex transaction opened with `db.connection.transaction()` (migrations) does not hold the connection lock as a whole. Migrations run during startup, before requests.
- Every API test directory (`tests/api/core/*`, `tests/api/plugins/*`) passes on SQLite, Postgres and MySQL, each directory in its own Jest process on a new database. Some admin and content-manager suites fail when a whole directory runs, depending on the order of the suites, because of data that earlier suites leave behind. They pass on their own, and in a fixed order (an alphabetical `--testSequencer`) the Knex engine fails the same tests. The whole API suite in one Jest process runs out of memory on both engines (about 60 MB of heap per suite).
- Tests gated on `ORM_TEST_POSTGRES` / `ORM_TEST_MYSQL` (JSON connection configs) compare the engines on those servers: every scalar type ([`scalar-types.test.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/orm/__tests__/scalar-types.test.ts)), row locks (`lock.test.ts`), populating more relations than MySQL can join (`many-relations.test.ts`), and schema sync after a rename migration and a retargeted relation (`renamed-between-syncs.test.ts`, `retarget-relation.test.ts`). They share tables, so run them with `--runInBand`.
- Every Drizzle query is re-emitted as a Knex `query` event on `db.connection`, so code that listens to it (the API tests' database reset, for example) keeps working. The event has `engine: 'drizzle'`.
- Knex parity quirk: populating a `morphOne` / `morphMany` whose target is a `morphToOne` with a `select` that leaves out the morph id column returns an empty value on the Knex engine, because it matches the rows to their owner by that column. Publish, discard draft and clone rely on that empty value, so the Drizzle engine returns it too. Fixing it means changing those document service flows first.
- Knex quirks the Drizzle engine does not copy:
  - A populate `offset` applies per owner. The Knex engine applies it once, to the query that loads the relation for every owner of a level, so the two only agree for a single owner (like `loadPages`).
  - A `count` populate of a join column relation with an `on` function returns `{ count }`. The Knex engine returns an empty list there.
- Sorts through relations are RQB relation orders. Several sorts through one relation are merged under its key, so a column sort placed between them (`[{ a: { x } }, 'title', { a: { y } }]`) runs after both. Through a `many` relation each key is aggregated on its own (`min` / `max`); the Knex engine takes all the keys from the same joined row (its first by the whole sort). They agree for a single key through a relation.

## Package layout

```
packages/core/database/src/
  schema/             # metadata -> Schema (no Drizzle types); stored after each sync
  orm/
    tables.ts         # Schema -> Drizzle tables, per dialect
    sync.ts           # SchemaSync: drizzle-kit snapshot diff
    relations.ts      # metadata -> RQB relations (join rows, not `through`)
    connection.ts     # Strapi-owned connections, lifted transactions; sqlite proxy driver + lock
    transaction.ts    # a Drizzle transaction as the transaction context expects it
    knex-bridge.ts    # Knex (deprecated) on the Drizzle connections
    query/vector.ts   # vector distances for $near and $nearest (see 07-vectors.md)
    relations-sql.ts  # entity manager join table statements in Drizzle `sql`
    index.ts          # engine selection; tables, relations and connection of a Database
    query/where.ts    # Strapi where and _q -> RQB filter
    query/find.ts     # findMany / findOne / count on RQB
    query/write.ts    # model table insert / update / delete
    query/query-builder.ts  # Strapi's QueryBuilder interface on the ORM
  entity-manager/     # relation logic, shared by both engines
  fields/             # toDB / fromDB, including vector
```

Only the files under `orm/` import `drizzle-orm` or `drizzle-kit`.

## Open questions

- Schema drift. The sync trusts the stored schema and does not look at the database, so a column
  changed by hand is not repaired. The Knex diff did read the database. A drift check could run
  drizzle-kit's introspection, filtered to Strapi's tables, and warn.
- `strapi.db.connection` stays a deprecated Knex instance on the Drizzle engine, running on Drizzle's
  connections. When to remove it is open.
- Drizzle 1.0 is still a release candidate.
