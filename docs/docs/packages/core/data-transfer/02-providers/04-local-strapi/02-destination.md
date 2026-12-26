---
title: Destination
description: 'Guide to using local Strapi instance as a data destination.'
tags:
  - providers
status: needs-review
review_notes:
  - Rollbacks says failed asset imports restore `uploads_backup_*`; `rollback()` only rolls back the DB transaction and the backup is removed when the assets stage finishes.
---

# Local Strapi Destination Provider

This provider will insert data into an initialized `strapi` instance using its database layer (`strapi.db`), rather than the Document Service.

## Provider Options

The accepted options are defined in `ILocalStrapiDestinationProviderOptions`.

```typescript
  getStrapi(): Core.Strapi | Promise<Core.Strapi>; // return an initialized instance of Strapi
  autoDestroy?: boolean; // shut down the instance returned by getStrapi() at the end of the transfer
  restore?: restore.IRestoreOptions; // the options to use when strategy is 'restore'
  strategy: 'restore'; // conflict management strategy; only the restore strategy is available at this time
  onTransferPhase?: (message: string) => void; // human-readable progress messages during restore preparation
```

`strategy` defines the conflict management strategy used. Currently, only `"restore"` is available as an option.

### Restore

A conflict management strategy of "restore" deletes all existing Strapi data before a transfer to avoid any conflicts.

The following restore options are available:

```typescript
export interface IRestoreOptions {
  assets?: boolean; // delete media library files before transfer
  configuration?: {
    webhook?: boolean; // delete webhooks before transfer
    coreStore?: boolean; // delete core store before transfer
  };
  entities?: {
    include?: string[]; // only delete these stage entities before transfer
    exclude?: string[]; // exclude these stage entities from deletion
    filters?: ((contentType: ContentTypeSchema) => boolean)[]; // custom filters to exclude a content type from deletion
    params?: { [uid: string]: unknown }; // params object passed to deleteMany before transfer for custom deletions
  };
}
```

### Rollbacks

This local Strapi destination provider automatically provides a rollback mechanism on error.

For Strapi data, that is done with a database transaction wrapped around the restore and the insertion of data and committing on success and rolling back on failure.

The provider opens that transaction inside `strapi.db.lifecycles.runDisabled()`, so the restore's writes skip the database lifecycles while the server's other requests still run them.

For Strapi assets (ie, the media library files) this is done by attempting to temporarily move the existing assets to a backup directory to `uploads_backup_{timestamp}`, and then deleting it on success, or deleting the failed import files and putting the backup back into place on failure. In some cases of failure, it may be impossible to move the backup files back into place, so you will need to manually restore the backup assets files.

### Restored file rows

Each asset is uploaded with the destination's upload provider. The source's `provider_metadata` is not passed to it, since it describes where the source stored the asset. With `restoreMediaEntitiesContent`, the restored file row, or the format of it, then gets the destination's `url`, `provider` and `provider_metadata`, or no `provider_metadata` when the destination provider sets none, so a later replace or delete finds the asset the destination stored.

Note: Because of the need for write access, environments without filesystem permissions to move the assets folder (common for virtual environments where /uploads is mounted as a read-only drive) will be unable to include assets in a transfer and the asset stage must be excluded in order to run the transfer.
