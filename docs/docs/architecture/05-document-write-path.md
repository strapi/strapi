---
title: Document write path
description: What happens between a call to strapi.documents(uid).create, update or publish and the webhook that reports it.
status: draft
review_notes:
  - Drafted from internal research notes on Strapi v5 internals and spot-checked against the code on releases/5.56.0; needs a maintainer review.
  - On develop, publish, unpublish and discardDraft also reject an empty documentId, and the entries service drops documentId from update data. This page does not describe those checks.
  - The page does not cover relation reordering during publish in detail (unidirectional, bidirectional and self-referential relation sync). It needs its own page.
  - 'A commit callback runs up to its first await before the write returns. destroy() waits at most 10 seconds for that database. Knex can resolve commit() when the database rejects COMMIT, and the callbacks still run.'
  - The webhook runner paragraph describes `contentTypeEvents` and `server.webhooks.deduplicateReleaseWebhooks`. Those claims were checked against `webhook-runner.ts`, `webhook-store.ts`, `document-service/events.ts`, and `content-releases` `release-run.ts`. The rest of this page was not re-verified.
  - The destination checks paragraph was checked against `webhook-destinations.ts`, `webhook-runner.ts`, `utils/address-ranges.ts`, and the admin `controllers/webhooks.ts`.
---

This page follows one write through the server. It explains the layers and the order in which they run. It is not an API reference for the Document Service.

## Documents and rows

A document is one logical entry. In the database, one document can have many rows in the content-type table.

- `documentId` identifies the document. All rows of the document share it. The database layer generates it with `createId` from `@paralleldrive/cuid2`, as the default value of the `documentId` attribute.
- `id` identifies one row. A row `id` can change: each publish deletes the old published rows and creates new ones.
- `publishedAt` separates versions. On a content type with draft and publish (D&P), `publishedAt: null` marks the draft row and a date marks the published row. Without D&P, every row has a `publishedAt` date and there are no drafts.
- `locale` separates languages. The i18n plugin adds a `locale` attribute to every content type. It is private when the content type is not localized.

A localized content type with D&P can have one draft row and one published row per locale. When the data of a new row already has a `documentId` (for example a new locale or a publish), the entries service looks for an existing row with the same `documentId`, the same locale (if localized) and the same state (draft or published, if D&P). It throws an `ApplicationError` if it finds one.

A relation can name its target by row `id` instead of `documentId`. When the entry written and the target both have D&P, the `id` resolves to the document and locale of that row, and the write links the row of that document with the status of the entry written, as a `documentId` does. A draft given the `id` of a published row links the draft row. A `disconnect` by `id` removes both the mapped row and the given row, so it also removes a link to the given row stored before. When that row does not exist, the write throws a `ValidationError`, as for a `documentId` (publish and discard draft skip the target instead). In every other case, the given row is linked. An `id` that matches no row is kept, and the entity validator rejects it. Only a positive integer that fits a 32-bit id column is looked up; any other numeric value is kept as given. A string `id` with leading zeros, such as `'02'`, is read as the number.

:::note
Use `documentId` for stable references. Do not store a row `id` of a D&P content type, because publish replaces the published row.
:::

## The layers

| Order | Layer           | Code                                 | What it does                                                                                                                                                  |
| ----- | --------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Factory         | `document-service/index.ts`          | `strapi.documents(uid)` returns one cached instance per content type. The instance wraps the repository with the middleware manager.                          |
| 2     | Middlewares     | `document-service/middlewares/`      | Runs the built-in `databaseErrorsMiddleware` first, then the middlewares added with `strapi.documents.use()`, in order.                                       |
| 3     | Repository      | `document-service/repository.ts`     | Each public method runs in `strapi.db.transaction()`. It turns the params into an internal query and calls the entries service. It schedules events.          |
| 4     | Entries service | `document-service/entries.ts`        | Resolves relation `documentId` values to row `id` values, checks uniqueness, runs the entity validator, writes components, then calls `strapi.db.query(uid)`. |
| 5     | Entity manager  | `@strapi/database` `entity-manager/` | Runs the database lifecycles, applies attribute defaults, inserts or updates the row, attaches relations and reads the row back.                              |
| 6     | Event manager   | `document-service/events.ts`         | After the commit, when something listens to the event, reads the row with a deep populate, sanitizes it and emits the event on the event hub.                 |
| 7     | Webhook runner  | `services/webhook-runner.ts`         | Queues the event and sends an HTTP `POST` to each enabled webhook for that event.                                                                             |

The built-in middleware converts invalid date, time, datetime, relation and boolean errors from the database layer into `ValidationError`. The list of these input errors lives in `packages/core/core/src/utils/database-input-errors.ts`. The entity service uses the same list, and so does the global error middleware (`middlewares/errors.ts`). Routes that call `strapi.db.query` directly therefore also answer these errors with a 400 instead of a 500.

## A create, step by step

```mermaid
sequenceDiagram
  participant Caller
  participant MW as Document middlewares
  participant Repo as Repository
  participant Entries as Entries service
  participant EM as Entity manager
  participant TX as Transaction context
  participant Hub as Event hub
  participant WH as Webhook runner

  Caller->>MW: strapi.documents(uid).create(params)
  MW->>Repo: next() calls create(ctx.params)
  Note over Repo: strapi.db.transaction() opens
  Repo->>Repo: param pipeline for status and locale
  Repo->>Entries: entries.create(queryParams)
  Entries->>Entries: uniqueness check and entity validator
  Entries->>EM: strapi.db.query(uid).create(data)
  EM->>EM: beforeCreate, insert, relations, findOne, afterCreate
  EM-->>Repo: row
  Repo->>TX: emitEvent registers an onCommit callback
  Note over TX: transaction commits, callbacks start
  Repo-->>MW: document
  MW-->>Caller: document
  TX->>Hub: emit entry.create with model, uid, entry
  Hub->>WH: listener adds a job to the queue
  WH->>WH: POST to each enabled webhook
```

The middlewares run outside the repository transaction. The transaction opens when the middleware chain calls the repository method. If the caller already runs inside `strapi.db.transaction()`, the repository reuses that transaction.

## Parameter pipeline

Each repository method builds its query with a pipeline of small transforms. For `create`, the order is:

1. `validateParams` checks filters, sort, fields and populate against the schema. It rejects a user-provided `lookup`. When `api.documents.strictParams` is `true`, it also checks `status`, `locale` and pagination, and rejects unknown root params.
2. `filterDataPublishedAt` sets `data.publishedAt` to `null` if the caller sent one. Callers cannot set it directly.
3. `setStatusToDraft` forces `status: 'draft'` on D&P content types.
4. `statusToData` writes `publishedAt`: `null` for a draft, the current date for published, and always the current date without D&P.
5. `defaultLocale` sets the default locale from the i18n plugin when the content type is localized and no locale is given.
6. `localeToData` writes the locale into `data` on localized content types. It rejects `'*'`.

Read methods use the same idea. `statusToLookup` and `localeToLookup` write conditions into an internal `lookup` object, and `transformParamsToQuery` merges `lookup` into the `where` clause.

## Create, update and publish

**`create`** writes one row. On a D&P content type, this is always the draft. The repository schedules `entry.create`. If the caller passed `status: 'published'`, it then calls the inner `publish` function and returns the published row.

**`update`** targets the draft row on a D&P content type. It looks for the row with the `documentId` and the requested locale.

- If the row exists, the entries service updates it, and the repository schedules `entry.update`.
- If the row does not exist, but the document exists in another locale, the repository creates a row for the new locale. It copies the non-localized fields from the default-locale row in the same status, or from another row in that status when the default locale has none. A component relation to the document itself targets the new row, so it is written once the row exists (`utils/copied-self-relations.ts`). A relation to another document that has no entry in the new locale is rejected with a `ValidationError`. It schedules `entry.create`, not `entry.update`.
- If the document does not exist, `update` returns `null`.

Before it writes any component, the entries service rejects a component id sent twice in one list: a repeatable component, a dynamic zone, or such a list nested at any depth in a component sent with an id. A component sent without an id is created, and creating it drops the ids nested in it, so its nested lists are not checked. Ids are compared as strings, so `1` and `"1"` are the same id. In a dynamic zone, only the same id for the same component type counts. The error is a `ValidationError` (400) whose `details.errors[0].path` names the repeated item, for example `['blocks', '0', 'inner', '1', 'id']`. Without this check, each copy would update the same stored row and only the last copy would be kept.

For each component or dynamic zone attribute present in the data, the entries service loads the stored components (with the ids of their media), deletes the ones that are no longer sent, creates the ones sent without an id, and compares the others with the data sent for them. The components of a dynamic zone are loaded whatever their registered type, including a type the zone no longer declares, so that they are deleted when they are no longer sent. A component is not written again when its scalars and media are stored exactly as sent, its relations arrive with empty `connect` and `disconnect` lists, and none of its nested components changed. When a whole list is unchanged and kept its order, its join rows are left alone too. Dates and times are compared as the database layer would store them, so a value that the write would normalize differently or reject counts as a change, and so does a value that cannot be compared with certainty, such as a password. When a database lifecycle subscriber listens to `beforeUpdate` or `afterUpdate` of a component type (`strapi.db.lifecycles.hasSubscribers`, which leaves out the database layer's own timestamps subscriber), its components are written on every save as before, so that each of them fires its events. The entry row itself is always updated, so `updatedAt` moves on every save.

If the caller passed `status: 'published'` and a row was written, `update` then calls the inner `publish` function.

**`publish`** exists only on D&P content types. For the requested locales, it:

1. reads the draft rows (with a deep populate) and the current published rows;
2. loads the relations that point to the current published rows;
3. deletes the current published rows;
4. sets `firstPublishedAt` on each draft if the content type has that field and the value is empty;
5. creates a new published row from each draft, with `publishedAt` set to the current date. The first publish of a locale takes its non-localized fields from a published row of another locale, if there is one, and links their component relations to the document itself to the new row;
6. points the loaded relations to the new published rows;
7. schedules one `entry.publish` per new row.

The draft rows stay. After a publish, the document has a draft row and a published row with the same content.

:::caution
When `create` or `update` calls the inner `publish` function, the call does not pass through the middlewares again. A middleware sees one call with `action: 'create'` or `action: 'update'`, not a separate `publish` call.
:::

The other D&P methods follow the same model. `unpublish` deletes the published rows. `discardDraft` replaces the draft rows with copies of the published rows. `discardDraft` does not discard a draft that has no published version. When the call matches drafts but none of the requested locales has a published version, it throws a `ValidationError`. On a localized type, the message and the error details name the requested locales that have a draft. A multi-locale call (`locale: '*'` or a list) rebuilds only the locales that have a published version, and does not delete or rebuild the draft-only ones. The i18n middleware still copies the non-localized fields of the rebuilt draft into the drafts of the other locales, draft-only ones included, as after any write to one locale. A call that matches no version at all returns empty `entries` and does not throw. `delete` removes all rows of the requested locales and throws if the caller passes `status: 'draft'`.

When a row goes away, through `delete`, `unpublish`, `discardDraft` or the replacement of a published row, its components go with it. The entries service collects the whole component tree level by level, with one lifecycle-free query per component type holding nested components, then removes it with one statement per component type and per relation attribute (`entityManager.deleteManyRelations` and `deleteMany`). When a database lifecycle subscriber listens to any delete lifecycle (`beforeDelete`, `afterDelete`, `beforeDeleteMany` or `afterDeleteMany`) of one of those component types (`strapi.db.lifecycles.hasSubscribers`), the components are deleted one by one instead, so that each of them fires its events and no subscriber receives an event it did not receive before. The read lifecycles that the per-row API fires as a side effect of each update or delete (`beforeFindOne`, `afterFindOne`) are not fired for a skipped write or a bulk deletion.

## Validation

The entries service calls the entity validator before each insert or update. The validator builds a Yup schema from the content type. It receives `isDraft`, which is `true` when `data.publishedAt` is empty. For drafts, it skips `required`, `min`, `minLength` and `regex` checks. When `api.documents.strictRelations` is `true`, it also enforces required relations and media on non-draft writes. On a non-draft update, a missing required field is accepted because the stored value is kept, but a required field set to `null` is rejected. A component sent without an `id` in a non-draft update is validated as on create, because the entries service creates it.

Each item of a repeatable component or a dynamic zone must be an object. A `null` item, or an item that is a string, a number or a list, is rejected with a validation error, in drafts too. yup would otherwise parse a JSON string into an object, and the sanitizers that run before the validator only visit objects.

A `unique` field inside a repeatable component or a dynamic zone is checked in two steps on non-draft writes. The validator first compares the value with the other items of the same payload, and then queries the database for other entries. The first step also compares the items of nested repeatable components across all their parents, so the same value under two different parent items is rejected, as the database check already does. Only values sent in the payload are compared: a component kept by `id` without its unique value is not part of the first step.

yup 0.32 leaves a validation pending when an async test rejects or when a lazy schema builder throws. The unique test, the builders of repeatable component and dynamic zone items and the blocks node builders are wrapped by the helpers in `entity-validator/settle.ts`. These helpers record the error and fail the value, so the validation settles, then the validator rethrows the original error. A database error during the unique check therefore ends in a 500, not in a validation error.

Database lifecycles run after the entity validator. Data that a `beforeCreate` or `beforeUpdate` subscriber adds is not validated.

## Transactions

Each public repository method runs inside `strapi.db.transaction()`. The transaction context uses `AsyncLocalStorage`. A nested call reuses the open transaction and does not commit it. Only the outermost transaction commits or rolls back.

Write methods (`create`, `update`, `delete`, `clone`, `publish`, `unpublish`, `discardDraft`) called while a transaction is already open run in a savepoint of it instead (`wrapWriteInTransaction` in `document-service/common.ts`). If the write throws, its queries are rolled back to the savepoint and its event callbacks are dropped, even when the caller catches the error and the outer transaction commits. The savepoint covers the repository method only: writes a document middleware makes after it stay. Rolling back to the savepoint also undoes queries that other calls ran concurrently on the same transaction. See [Transactions](../packages/core/database/02-transactions.md).

Database lifecycles run inside the transaction. If the transaction rolls back later, a side effect in a lifecycle subscriber, such as an HTTP call, is not undone.

## Events and webhooks

The repository does not emit events directly. `emitEvent` calls `strapi.db.transaction(({ onCommit }) => ...)` and registers a callback. The callback runs only after the outermost transaction commits. It does not run on rollback.

The transaction context starts those callbacks after the commit and does not wait for them. Each callback runs synchronously up to its first `await` before `strapi.db.transaction` resolves, and the rest of it runs after. Callbacks from one commit run together. A callback that throws is logged, and the other callbacks still run. A rollback callback that throws is logged and does not replace the error from the write. `db.destroy()` waits up to 10 seconds for callbacks that belong to that database, then closes the pool. Callbacks still running at the deadline are left running. `emitEvent` catches and logs its own errors.

Knex resolves `commit()` even when the database rejects `COMMIT`. The rejection is on the transactor's `executionPromise`. The callbacks still run in that case, and the transaction call still resolves.

When the callback runs, the event manager:

1. checks `strapi.eventHub.hasListeners(eventName)`. When no listener or subscriber would receive the event, it stops here: the deep populate below is the expensive part of an event, and nothing would read its result;
2. reads the row again with a deep populate, except for `entry.delete` and `entry.unpublish`, where the row is gone;
3. sanitizes it with `defaultSanitizeOutput`, which removes private fields;
4. calls `strapi.eventHub.emit(eventName, { model, uid, entry })`.

| Method         | Events                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------- |
| `create`       | `entry.create`, then `entry.publish` if `status: 'published'`                                     |
| `update`       | `entry.update`, or `entry.create` for a new locale, then `entry.publish` if `status: 'published'` |
| `clone`        | `entry.create` per new row                                                                        |
| `delete`       | `entry.delete` per deleted row                                                                    |
| `publish`      | `entry.publish` per new published row                                                             |
| `unpublish`    | `entry.unpublish` per deleted published row                                                       |
| `discardDraft` | `entry.draft-discard` per new draft row                                                           |

The webhook runner adds an event hub listener for an event when the first webhook for that event is registered. Registration includes events selected for every content type and events selected for one content type. The listener only adds a job to an in-memory queue with a concurrency of 5. For each job, the runner sends a `POST` to each enabled webhook that the event triggers. An event listed in `events` triggers the webhook for every content type. An event listed only in `contentTypeEvents` triggers it when `info.uid` is that content type. The body is `{ event, createdAt, model, uid, entry }`. The headers are the `server.webhooks.defaultHeaders`, the webhook headers, `X-Strapi-Event` and `Content-Type: application/json`. Each request has a 10-second timeout. The runner does not retry. In the event path, it also does not report failed deliveries: `run()` turns network errors and non-2xx responses into a returned status object, and `executeListener()` does not read that object.

`server.webhooks.deduplicateReleaseWebhooks` defaults to `false`. Set it to `true` to skip `entry.publish` and `entry.unpublish` for a webhook that also lists `releases.publish`, when that event is the release action in progress. The runner matches the content-type UID, `documentId`, locale, and event name. A webhook that does not list `releases.publish` still receives the entry events. Standalone publish, unpublish, and delete events stay as they are. With the option omitted or set to `false`, a release still sends one entry webhook per action and the `releases.publish` webhook.

When the option is `true`, the event manager keeps the request context from the moment the event was scheduled. The commit callback emits the event inside that context, so the runner can still read the release action after the document operation has returned. Content Releases writes that action onto the context only while the option is on.

`server.webhooks.destinationChecks` holds checks on where webhooks are sent. `getDefaultDestinationChecks()` turns the three block options on when `NODE_ENV` is `production` and leaves every check off otherwise; the runner reads it once, when it is created. `blockLoopback`, `blockPrivateNetworks` and `blockLinkLocal` each block a set of address ranges, listed in `utils/address-ranges.ts`. The admin webhooks controller calls `webhookRunner.checkDestination(url)` when a webhook is created or its URL changes. That call resolves every address of the hostname and returns what blocks the first one in an enabled range. With `checkOnSend`, `run()` sends through an undici dispatcher that applies the same check to each address it connects to. Behind a proxy set with `server.proxy.*`, the runner checks the hostname before each request instead, because the proxy opens the connection. With Node's `NODE_USE_ENV_PROXY`, `utils/env-proxy.ts` works out per request whether Node would use a proxy for that scheme and host (`NO_PROXY` included): a proxied request is checked beforehand and sent through a `ProxyAgent` for that proxy, and a direct one keeps the checking dispatcher. `redirects` is `follow` or `none` (fetch returns the redirect response). Fetch follows redirects itself, except with `checkOnSend` when a `server.proxy.*` proxy is set or Node's proxy support is on: the runner then follows them, so that each target is checked and routed on its own. Webhooks that the provider reads at bootstrap, and the ones created with `webhookStore.createWebhook`, are not checked when they are saved.

When a webhook is created or updated, the webhook store rejects events that are not in its allowed list. It checks both `events` and `contentTypeEvents`. Core allows the six `entry.*` events. Plugins add their own events with `addAllowedEvent`. `contentTypeEvents` maps a content-type UID to event names. The store does not keep a per-type event that is already in `events`. A webhook saved before this field existed is read as an empty map.

## Code map

| Concern                          | Path                                                                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Factory and middleware wiring    | [`packages/core/core/src/services/document-service/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/index.ts)                                                   |
| Middleware manager               | [`packages/core/core/src/services/document-service/middlewares/middleware-manager.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/middlewares/middleware-manager.ts) |
| Database errors middleware       | [`packages/core/core/src/services/document-service/middlewares/errors.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/middlewares/errors.ts)                         |
| Repository methods               | [`packages/core/core/src/services/document-service/repository.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/repository.ts)                                         |
| Transaction wrapper              | [`packages/core/core/src/services/document-service/common.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/common.ts)                                                 |
| D&P transforms                   | [`packages/core/core/src/services/document-service/draft-and-publish.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/draft-and-publish.ts)                           |
| i18n transforms                  | [`packages/core/core/src/services/document-service/internationalization.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/internationalization.ts)                     |
| Entries service                  | [`packages/core/core/src/services/document-service/entries.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/entries.ts)                                               |
| Event manager                    | [`packages/core/core/src/services/document-service/events.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/document-service/events.ts)                                                 |
| Entity validator                 | [`packages/core/core/src/services/entity-validator/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/entity-validator/index.ts)                                                   |
| `documentId` default             | [`packages/core/core/src/utils/transform-content-types-to-models.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/utils/transform-content-types-to-models.ts)                                   |
| Entity manager                   | [`packages/core/database/src/entity-manager/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/entity-manager/index.ts)                                                                 |
| Transactions                     | [`packages/core/database/src/transaction-context.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/database/src/transaction-context.ts)                                                                   |
| Event hub                        | [`packages/core/core/src/services/event-hub.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/event-hub.ts)                                                                             |
| Webhook runner                   | [`packages/core/core/src/services/webhook-runner.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/webhook-runner.ts)                                                                   |
| Webhook destination checks       | [`packages/core/core/src/services/webhook-destinations.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/webhook-destinations.ts)                                                       |
| Webhook store and allowed events | [`packages/core/core/src/services/webhook-store.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/webhook-store.ts)                                                                     |
| Document Service types           | [`packages/core/types/src/modules/documents/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/types/src/modules/documents/index.ts)                                                                 |

## Related

- [Extension points](./04-extension-points.md)
- [Container and registries](./03-container-and-registries.md)
- [Glossary](./11-glossary.md)
- [`@strapi/core` package](../packages/core/core/index.md)
- [`@strapi/database` package](../packages/core/database/index.md)
