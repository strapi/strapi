---
title: '@strapi/upload'
sidebar_label: 'upload'
description: 'Upload plugin: the Media Library, file and folder storage, image processing, and upload providers.'
package: '@strapi/upload'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
  - AI metadata, MCP tools and the GraphQL extension are not documented beyond a mention. Add pages for them.
---

## Purpose

`@strapi/upload` is the plugin that stores files for a Strapi application. It provides the Media Library in the admin panel, the upload routes of the admin API and the Content API, and the file and folder content types. It processes images and hands the files to an upload provider.

The plugin has a server part (`strapi-server`), an admin part (`strapi-admin`) and shared code (`shared/`, bundled into both parts and not exported). The plugin loader always enables it. The `media` attribute of any content type points to its files. The provider packages under `packages/providers/upload-*` implement the storage.

## Key concepts

### Content types

The plugin declares two content types: `plugin::upload.file` and `plugin::upload.folder`. Both are hidden from the content manager and the content-type builder. A file has a morph relation named `related` to the entries that use it. A folder has `parent`, `children` and `files` relations, and a unique `path` and `pathId`. The relations build the folder tree of the Media Library.

### Upload provider

`register` in `server/src/register.ts` creates the provider and stores it in `strapi.plugin('upload').provider`. `createProvider` reads `provider`, `providerOptions` and `actionOptions` from the `plugin::upload` config. The default provider is `local`. It loads `@strapi/provider-upload-<name>`, or the module of that name, and calls its `init(providerOptions)`. The provider must implement `delete` and either `upload` or `uploadStream`. `createProvider` wraps the provider's enumerable function members, and the contract methods it reads through the prototype, in an async function that defaults its options argument to `actionOptions[methodName]`: the second argument, or the third for `replace` and `replaceStream`, where a `null` entry counts as missing. A provider-specific method on a class prototype is not exposed. It forwards the arguments after the options, and runs the provider's methods with `this` bound to the provider instance. `isPrivate`, `getSignedUrl`, `checkFileSize` and `extend` fall back on defaults from a base prototype. See [Providers](./01-backend/00-providers.md) for the full contract.

### Upload flow

The controllers call `prepareUploadRequest` to validate the MIME types before any work starts. The `upload` service in `server/src/services/upload.ts` then builds the file info, optimizes images and checks the size limit. It sends the file to the provider service, which prefers `uploadStream` over `upload`. It saves the `plugin::upload.file` entry and emits a `media.create` event, or `media.update` and `media.delete` for the other actions. The option `concurrentUploadSize` sets how many files one request processes at the same time.

If one file in a multi-file upload fails, the service removes the files that the same request already saved. Each removal deletes the file from the provider and the database, including its image formats such as thumbnails. The removals run in chunks of `concurrentUploadSize`. The service rethrows the original error. A failed removal is logged and not rethrown. Rolled-back files emit `media.create` when they are saved and `media.delete` when they are removed, so webhook consumers see both events. Known limitation: a file whose own upload fails after the provider write is not rolled back, because it never reaches the rollback list. This happens when `add()` throws, or when an image format fails after the original was uploaded. This is tracked in [#28012](https://github.com/strapi/strapi/issues/28012).

### Size limits

Two limits apply to an uploaded file. The `strapi::body` middleware rejects a request whose files add up to more than `formidable.maxFileSize` while it parses it, before the plugin runs. formidable 2.x counts the file bytes of the whole request, not of each file, so a batch of small files can hit the limit too. The plugin then rejects a file above `upload.config.sizeLimit` (default 1 GB) in `checkFileSize`. The base provider in `server/src/register.ts` implements it, and a provider can override it, as `@strapi/provider-upload-local` does. A URL import checks `sizeLimit` while it downloads the file, in `fetchUrlToInputFile`.

Each rejection carries a `details` object that names the limit, typed as `UploadTooLargeDetails` in `shared/contracts/files.ts`, with the limit in bytes:

- The body parser answers with a 413 `PayloadTooLargeError` and `{ code: 'FileTooBig', limit }`.
- `checkFileSize` throws a `PayloadTooLargeError` (413) with `{ code: 'SizeLimitExceeded', limit }`. When `@strapi/provider-upload-local` applies the deprecated `upload.config.providerOptions.sizeLimit`, the details also have `setting: 'upload.config.providerOptions.sizeLimit'`, and the admin names that setting instead of `upload.config.sizeLimit`.
- A URL import throws an `ApplicationError` with `{ code: 'SizeLimitExceeded', limit }`. The response is a stream with status 200, so the error reaches the admin as a `file:error` event that carries the same details.

The admin reads them in `admin/src/utils/getUploadTooLargeError.ts`. It treats a 413 that is not a Strapi `PayloadTooLargeError` as a limit outside Strapi, such as a reverse proxy.

`register` calls `warnOnSizeLimitMismatch` (`server/src/size-limit-warning.ts`). It logs one warning when `sizeLimit` is higher than the body parser limit, because files between the two are rejected by the body parser. It compares the effective values, so it stays quiet when both are at their defaults (1 GB and 200 MiB), which have always been in that state. A `sizeLimit` or `maxFileSize` set explicitly to its default cannot be told apart from an unset one, so that pair stays quiet too.

### MIME type validation

`server/src/utils/mime-validation.ts` decides whether a file is accepted. It compares the declared type, the type from the file extension and the type detected from the content against the `allowedTypes` and `deniedTypes` lists. See [MIME type validation](./01-backend/01-mime-validation.md).

### Image processing

The `image-manipulation` service uses `sharp`. It checks that a file is a valid image, optimizes it, and generates a thumbnail and the responsive formats. The stored settings `sizeOptimization`, `responsiveDimensions` and `autoOrientation` control these steps. `bootstrap` writes their defaults into the plugin store.

### Private providers and signed URLs

A provider can return `true` from `isPrivate()` and implement `getSignedUrl(file)`. In that case, `signFileUrlsOnDocumentService` adds a document service middleware. The middleware signs the file URLs in the results and removes signatures from the data that callers write. `signFileUrls` in `server/src/services/file.ts` sets `isUrlSigned` on the file and on each format. It is `true` when `getSignedUrl` returns a different URL, or when the value passed in was already `true`, and `false` otherwise. Files are often signed twice in one request (by the upload service, then by the controller), and the S3 presigner returns the identical URL within the same second, so keeping an earlier `true` stops the second pass from clearing it. Blocks images are stored JSON and can carry a stale flag saved from an earlier response, so the middleware drops their flags, and those of their formats, before signing them. The S3 provider with a `baseUrl` returns the URL unchanged, so those files are not flagged, and the admin still adds its cache-busting parameter to them.

### Blocks image nodes

Blocks image nodes store a snapshot of the media file, including its formats and dimensions. The [`refreshBlocksImagesOnDocumentService` middleware](https://github.com/strapi/strapi/blob/develop/packages/core/upload/server/src/services/extensions/index.ts) refreshes that snapshot from the current file row on document service results. It looks up files by hash, removes nodes for deleted or non-image files, and leaves nodes without a hash unchanged. It preserves the stored URL when the provider is unchanged, and uses the current file URL when the provider changes.

### Asset usage

An asset is used when at least one row of the join table of the file `related` relation (`files_related_mph` by default) references it. This covers media fields of content types, and media fields inside components and dynamic zones, because each component has its own row. Drafts, published versions and every locale count, and the permissions of the viewer are ignored. `getUsedFileIdsSubquery` in `server/src/services/file.ts` holds this definition. With the `unstableMediaLibraryAssetUsage` [future flag](../../../architecture/10-future-flags.md), the admin files list accepts an `isUsed` filter that uses it, and the Media Library offers it as the Usage status filter (see [Asset list](./02-admin/01-asset-list.md#filters-and-sort)). The flag name is in `shared/constants.ts`, so the server and the admin read the same value.

The same flag enables `GET /upload/files/:id/references`, which lists the documents that use an asset, one item per document, with a status per locale. Unlike the `isUsed` filter, it resolves component rows to the entry that owns them and applies the Content Manager read permissions of the viewer; documents the viewer cannot read are only counted (`meta.counts.hidden`).

`POST /upload/files/usage-count` counts the documents that use a selection, for the delete dialogs. The body holds `fileIds` and `folderIds`; a folder includes the files of all its subfolders. It answers the number of documents per selected file, and per selected folder its number of files, of documents and its used files. `meta.counts` gives the number of files (`assets`), of used files (`usedAssets`) and of documents (`total`) across the selection, each counted once, and the documents with a selected file in a published version (`published`) or in a required media field (`requiredField`). A document counts once, whatever its versions and locales, and every document counts, whatever the viewer can read. The files themselves must be readable: the conditions of `plugin::upload.read` (`admin::is-creator`…) apply to the selected files and to every file of the selected folders, and one that the viewer cannot read makes the whole request a 403. Unknown ids are refused with a 400 `ValidationError` listing them, and so is a selection of more than 5000 files or 500 folders. It resolves references with the same service as the references endpoint (`services/asset-references`), so it ignores orphaned component rows too, and it counts in memory from one row per entry version: only the file counts of folders are computed in the database.

A component row that outlives its entry keeps its media references, so the `isUsed` filter still counts its assets as used, while the references endpoint ignores it, because no entry owns it. The Document Service cleans these rows up when it deletes an entry, but `strapi.db.query(uid).deleteMany` does not ([#25852](https://github.com/strapi/strapi/pull/25852)), and existing databases can already hold such rows. Whether usage should ignore them must be decided before the future flag is removed.

### Admin part

The admin entry adds the Media Library menu link and its settings page, registers the `media` field input, and registers the `media-library` dialog component. `bootstrap` on the server registers the permission actions, for example `plugin::upload.assets.create`, and the webhook events. The redesigned Media Library is the default. The `useLegacyMediaLibrary` key in `config/features` selects the legacy one from `admin/src/legacy`. Plugins add a column and toolbar filters to the redesigned Media Library page with two hooks. Read [List columns and filters](../admin/list-extensions.md#media-library).

The [Admin](./02-admin/00-overview.md) pages document the admin code: its layout, the [asset list](./02-admin/01-asset-list.md), the [asset details drawer](./02-admin/02-asset-details-drawer.md), [forms](./02-admin/03-forms.md), [uploads](./02-admin/04-uploads.md), the [media field and picker](./02-admin/05-media-field-and-picker.md), [drag and drop](./02-admin/06-drag-and-drop.md), [data fetching](./02-admin/07-data-fetching.md) and [testing](./02-admin/08-testing.md).

### Read-only items

A file or folder that the server sends with `readOnly: true` can be seen but not changed in the Media Library. Core never sets the flag; a plugin does, for example to show files that a user may only read, and can add a `readOnlyReason` written for the user.

- The item shows a lock next to its name, with the reason on hover. It is not dimmed, since it still opens. Its details drawer shows the lock next to the title and the reason as text above the fields, or "This file is read-only." without a reason.
- It cannot be edited, replaced, deleted, moved or dragged, and its checkbox is disabled, so no bulk action reaches it. An item that becomes read-only while selected leaves the selection. A right-click on it clears the selection and offers only the actions that change nothing.
- A read-only folder takes no upload and no new folder when it is open, with the lock and reason next to its title. The items inside keep their own flags: a writable file in it can still be moved out or deleted. The move dialog and the file's location field do not offer it as a destination, and a drop on it moves nothing and shows the reason. Files dropped from the desktop on an open read-only folder upload nothing and show the reason too.
- In the media picker of the Content Manager, a read-only file can still be picked for a media field.

The admin reads the flags from every response that lists or returns items, so a plugin sets them on all of them: `GET /upload/files` and `/upload/files/:id` (grid, table, details drawer; this one answers the file itself, not `{ data }`), `GET /upload/folders` (list, location field), `GET /upload/folders/:id` (the open folder, which gates upload and new folder) and `GET /upload/folder-structure` (tree, move dialog, and every drop on a folder, in the grid, the table and the tree). A plugin that flags `/upload/folders` but not the structure shows the lock in the list, but a drop on that folder there is not refused.

The flag is a display hint: the server must still refuse the changes. It covers the item only: deleting or moving a writable folder still acts on the read-only items inside it, unless the plugin also flags the folder or the server refuses. The legacy Media Library (`useLegacyMediaLibrary`) ignores it.

Limits of the admin side:

- In the list, the reason opens on hover only; screen readers read it as the lock's label. Keyboard and touch users read it in the details drawer.
- While a folder loads, its flag is not known yet, so upload and new folder show until it arrives, as they do without a plugin.

## Related

- [Extension points](../../../architecture/04-extension-points.md): the plugin loader enables this plugin, and the plugin adds a document middleware.
- [Document write path](../../../architecture/05-document-write-path.md): the signing middleware runs in the Document Service chain.
- [`@strapi/provider-upload-local`](../../providers/upload-local/index.md): the default provider.
- [`@strapi/provider-upload-aws-s3`](../../providers/upload-aws-s3/index.md): a remote provider.
- [`@strapi/provider-upload-cloudinary`](../../providers/upload-cloudinary/index.md): a remote provider.
- [`@strapi/admin`](../admin/index.md): hosts the field registry and the menu API that the admin part uses.
- [`@strapi/utils`](../utils/index.md): provides the file helpers and error classes.
