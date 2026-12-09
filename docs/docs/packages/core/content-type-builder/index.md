---
title: '@strapi/content-type-builder'
sidebar_label: 'content-type-builder'
description: 'Core plugin that creates and edits content types, components and folder groups from the admin panel by writing schema files.'
package: '@strapi/content-type-builder'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
---

## Purpose

`@strapi/content-type-builder` (CTB) is a core plugin that lets a developer model data in the admin panel. The server part reads the registered content types and components. It writes the changes as schema files in the application source, and then reloads the server. The admin part is the visual editor for these schemas.

The write routes work only in development, with `autoReload` on. Other packages rely on it in two ways. The Content Manager shows the content types that CTB creates. Plugins such as `i18n` extend the CTB forms through the `forms` API of the admin plugin. Application developers commit the files that CTB writes.

## Key concepts

### Schema files are the source of truth

CTB does not store schemas in the database. A content type of an API lives in `src/api/<api>/content-types/<singularName>/schema.json`. A component lives in `src/components/<category>/<name>.json`. A content type from a plugin lives under `src/extensions/<plugin>/content-types/`. At the next boot, `@strapi/core` loads these files and `@strapi/database` syncs the tables. Read [Schema sync](../../../architecture/07-schema-sync.md).

### Schema builder

`createBuilder()` in [`services/schema-builder`](https://github.com/strapi/strapi/tree/develop/packages/core/content-type-builder/server/src/services/schema-builder) copies the current `strapi.contentTypes` and `strapi.components` into an in-memory model. It offers create, edit and delete methods for both. `writeFiles()` flushes every changed schema to disk. `rollback()` restores the files that `writeFiles()` changed: a save rejected before the write, for example by the relation pair check, writes no file, including the extension schema of a plugin content type. If a write fails, the builder waits for the other writes to settle, rolls back, and the service throws `Invalid schema edition`. When a component changes category, its uid changes too. `writeFiles()` then calls `renameComponentRows()`, which rewrites the stored uid in one transaction: `component_type` in the `*_cmps` join tables and the type column of the polymorphic tables, for example `related_type` in `files_related_mph` for media. This runs before the reload, while `strapi.db.metadata` still locates those tables. If the rewrite fails, the builder rolls back the files. `updateSchema` and the kind change of `editContentType` call `writeFiles({ renameComponentRows: false })` and then `renameComponentRows({ beforeCommit })`, which writes `groups.json` inside the row transaction, after the rewrite and before the commit. A failed folder commit therefore rolls the rows back as well, and the caller restores the files. The `beforeCommit` callback must not query the database: the transaction holds the only connection of a SQLite pool. If the database `COMMIT` itself fails after `groups.json` is written, `groups.json` keeps the new folder layout; this is harmless, because unknown uids are dropped when the file is read. Content-history versions keep the old uid in their JSON `data`, so a version saved before the move cannot be restored after it. The rewrite runs only against the database of the instance that saved the change: other databases that receive the new schema files (staging, production) lose the entries of the moved component at their next boot that syncs a schema change, unless the rename is replayed there.

### Relation pairs

Before `writeFiles()` writes a file, `assertRelationPairs()` checks the relations of the save against the schemas as the whole save leaves them. A relation sent with `targetAttribute` gets its other side from `setRelation`. Two kinds of relation keep the side they are sent with, and nothing writes their other side: a new relation of a content type sent in the stored format (`inversedBy` or `mappedBy`, no `targetAttribute`), and every relation of a component. `assertStoredSide` refuses them unless the attribute that this side names on the target points back to them with the opposite side (`mappedBy` for an `inversedBy`) and the matching kind (a `manyToOne` owner has a `oneToMany` inverse side). The route answers 400 with a message that names both attributes, so the next boot cannot fail on that pair. An attribute that exists before the save is read as if it had `targetAttribute`, so a GET response sent back unchanged still saves. Only the routes that save one content type or one component accept the stored format: the `update-schema` validation drops `inversedBy` and `mappedBy`. When the `content-types` service creates or edits one content type, it runs the check before it generates or backs up API folders, so that refused save changes no file. The batch `createContentTypes` generates the API folders of every content type first: when `writeFiles()` refuses the save, the rollback removes them.

### Batch update

The admin panel does not save one attribute at a time. It sends the whole change set to `POST /content-type-builder/update-schema`. Each content type, component and attribute in the payload has an `action` (`create`, `update` or `delete`). The `schema` service applies the payload to the builder, writes the files, generates or clears API folders, and commits the folder groups last. On error, `rollbackSchemaMutation` restores the touched files. Code: [`services/schema.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/content-type-builder/server/src/services/schema.ts).

After the files are written, CTB emits `content-type.create|update|delete` and `component.create|update|delete` on `strapi.eventHub`, one event per changed schema. It awaits each event before the controller triggers the reload, for at most 2.5 seconds: past that, `emitSchemaEvent` logs a warning with `strapi.log.warn`, leaves the listeners running and moves on, so a listener that never settles cannot hang the save. If a listener throws, `emitSchemaEvent` logs the error with `strapi.log.error` and the request still succeeds, because the schema change is already on disk. Code: [`utils/events.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/content-type-builder/server/src/utils/events.ts).

### Reload after a write

After a successful update, the `schema` controller sets `strapi.reload.isWatching` to `false`, sends the `didUpdateCTBSchemaBatch` telemetry event and one event per created content type or switched setting, and calls `strapi.reload()` once all events settle, or after 2.5 s (`scheduleReloadAfterOutboundTelemetry`). A restart that starts first would drop the event. The reloader sends a `reload` message to the parent process of `strapi develop`, which restarts the server. The route `GET /update-schema-status` returns `isUpdating`. The admin polls it with `useServerRestartWatcher` (logic in `watchServerRestart.ts`) every 200 ms until the server is back, for at most 30 s. Each request is aborted after 5 s: `strapi develop` restarts by replacing its cluster worker, and a request that reaches the server during the swap can be accepted and never answered. When the update throws, the server does not restart. The controller calls `strapi.reload.resumeWatching()`, so file edits restart the server again, and sets `isUpdating` back to `false`. The other write controllers (`content-types`, `components`, `component-categories`) do the same. Do not set `isWatching` back to `true` instead: going from `false` to `true` makes the reloader skip the next `strapi.reload()`, so the next successful save would not restart the server. A save refused after it wrote files rolls them back before the controller resumes watching, but the file watcher reports these writes later. The watcher of `strapi develop` records the content of the files when watching resumes and restarts only for a file that differs from it, so the rollback does not restart the server. See [develop](../strapi/commands/02-develop.md).

### Development-only writes

The `isDevelopmentMode` middleware guards every write route. It throws a `PolicyError` unless `autoReload` is `true`. This blocks schema changes in production, where a restart is not safe. The read routes do not use it. See [`middlewares/is-development-mode.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/content-type-builder/server/src/middlewares/is-development-mode.ts).

### API generation

When CTB creates a content type, `content-types.generateAPI` calls `@strapi/generators` to create the API folder with a controller, a service and a router. The `api-handler` service backs up and removes these folders when a content type is deleted. CTB manages only `api::` content types for deletion. See the [`@strapi/generators` package page](../../generators/generators/index.md).

### Content structure (folders)

The `content-structure` service writes the folder groups that the admin navigation shows. The file is `src/content-structure/groups.json`. It is application source, not content data. Read [Content structure file](./01-content-structure.md).

### Typed contracts

With strict types, lookups of the plugin resolve to the contracts it registers in `server/src/types/`. Read [TypeScript](../../../contributing/05-typescript.md) for the registries.

- The seven services (`api-handler`, `builder`, `component-categories`, `components`, `content-structure`, `content-types`, `schema`) have hand-written contracts in `types/services.ts`. Members that only CTB calls are tagged `@internal`. `schema.renameAttribute`, which the `strapi` CLI calls, is not.
- The five controllers (`builder`, `component-categories`, `components`, `content-types`, `schema`) have contracts in `types/controllers.ts`. The admin and Content API routes are checked against them with `Core.RouterInputFor`. The `schema` controller is a factory, checked with `Core.ControllerFactory`.
- The `content-type.*` and `component.*` events carry a read-only `ContentTypeHandler` or `ComponentHandler`: the schema as the builder wrote it, not the loaded schema. The `component.*` payload is typed `ComponentHandler | undefined`, because `updateSchema` reads it from the builder's component map.
- The `plugin::content-type-builder` config and the `isDevelopmentMode` middleware are registered too.

Without strict types, the lookups keep their previous types.

### Admin editor

The admin part registers a menu link and the plugin API `forms`, which other plugins use to add fields and validation to the CTB modals. `DataManagerProvider` keeps the working copy of the schema in a Redux slice with undo and redo (`undoRedo.ts`). Modals in `components/FormModal` edit attributes and types. The read permission is `plugin::content-type-builder.read`, which `bootstrap` registers.

A plugin adds items to the content type modal with `forms.extendContentType({ validator, form: { base, advanced } })`, all optional: `base` items show at the end of the **Basic settings** tab, `advanced` items at the end of **Advanced settings**, as `i18n` does with its localization checkbox. Each returns a list of form items. An item named `pluginOptions.<plugin>.<key>` is saved in the schema's `pluginOptions`, which the plugin's `validator` checks. An error on the item, or on a key under it, marks the tab that holds it; the item shows an error on its own name, and a custom input shows its nested errors itself. A handler that is not a function, throws, or returns no list is skipped, and items without a `name` (such as sections) are dropped, with one error in the console for each handler: the plugin's `validator` still runs, so it can refuse a save for an item that does not show. Changing an item clears its errors, nested ones included. A custom input of the content type modal gets a `kind` prop: on create, the kind of the new content type; on edit, the value in the form. The `base` and `advanced` handlers do not get the kind. `forms.extendFields(fields, ...)` does the same for attributes, but only its `advanced` items are shown. Code: [`utils/formAPI.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/content-type-builder/admin/src/utils/formAPI.ts).

`GET /content-type-builder/schema` returns `settings` next to the schemas: the `renameMigrations` plugin setting, and `strictRelations`, which is `true` only when `api.documents.strictRelations` is the literal `true` (the document service rejects other non-boolean values). The document service enforces `required` on relations and media only under that flag. When `strictRelations` is `false`, the advanced form of relation attributes disables the **Required** checkbox, with a hint and a tooltip explaining the flag. Media attributes, single or multiple, keep an editable checkbox because the Content Manager already requires them on publish. A `required: true` already in the schema stays checked, and the save keeps it.

## Related

- [Schema sync](../../../architecture/07-schema-sync.md): what happens to the tables after CTB writes a file.
- [Server lifecycle](../../../architecture/02-server-lifecycle.md): how the reload replays register and bootstrap.
- [Extension points](../../../architecture/04-extension-points.md): the `src/extensions` folder and plugin content types.
- [`@strapi/content-manager`](../content-manager/index.md): edits the documents of the types that CTB defines.
- [`@strapi/core`](../core/index.md): loads schema files and provides `strapi.reload`.
- [`@strapi/i18n`](../../plugins/i18n/index.md): extends the CTB forms.
- [`@strapi/database`](../database/index.md): creates the tables for the schemas.
- [`@strapi/generators`](../../generators/generators/index.md): creates the API folders.
