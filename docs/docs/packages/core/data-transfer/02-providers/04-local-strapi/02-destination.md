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
    filters?: ((contentType: Struct.ContentTypeSchema) => boolean)[]; // custom filters to exclude a content type from deletion
    params?: { [uid: string]: unknown }; // params object passed to deleteMany before transfer for custom deletions
  };
}
```

#### Excluded models

`deleteEntitiesRecords` (`strategies/restore/index.ts`) clears every content type in `strapi.contentTypes` and every internal model registered through `strapi.get('models')` (for example `strapi::core-store` or `admin::mfa-factor`), unless the options leave it out. Internal models run `deleteMany({})` directly. `include` narrows the set, and `exclude` always wins over `include`: a uid in both lists is kept.

The provider adds no exclusion of its own, so a caller that passes no `entities` options clears every model. The callers in Strapi exclude the protected types themselves:

- The CLI (`strapi import`, and `strapi transfer` into the local instance) builds the options with `parseRestoreFromOptions` (`packages/core/strapi/src/cli/utils/data-transfer.ts`). Its `exclude` lists the protected transfer uids from `getProtectedTransferUIDs` (`transfer-policy.ts`): every `admin::` content type and every `admin::` internal model. It also lists the official ignored types (content releases) and `--exclude-content-types`. Because `exclude` wins, the `include` lists built for `--only content`, `--exclude config` and `--only-content-types` can never clear them either.
- A remote push into this instance goes through `normalizeRemoteRestoreOptions` (`transfer-policy.ts`), which adds the same uids to `exclude` and drops `admin::` uids from `include`.

The `admin::` internal models are not in `strapi.contentTypes`, so no source streams them and the `admin::` entity filter never sees them. Without the exclusion, a restore would clear them and nothing would write them back: for example, every admin user's two-factor factors and recovery codes. See [Admin two-factor authentication](../../../../../architecture/12-admin-two-factor.md).

The configuration stage is separate: with `configuration.coreStore`, the restore replaces the `strapi::core-store` rows with the source's, except the keys from `getProtectedCoreStoreKeys` (`transfer-policy.ts`). Those are the admin's security policy: `core_admin_security-settings` (two-factor enforcement mode, grace days, trusted devices, passkeys) and `core_admin_mfa-feature-state` always, plus `core_admin_auth` (SSO settings) when the destination runs with the `unstableAdminMfa` future flag. Both paths that clear `strapi::core-store` leave them out of their `deleteMany` (`clearParams`): `deleteConfigurationRecords`, and `deleteEntitiesRecords`, which clears it as an internal model in a full restore, and `restoreCoreStore` (`strategies/restore/configuration.ts`) skips a streamed row as `checkCoreStoreKey` (`transfer-policy.ts`) decides, from the key alone and never from what the destination holds. A database collation could match a differently written key to a protected row (MySQL's default ignores case, accents, width and trailing spaces), even one the destination does not hold yet, so the check works on the key's characters. `A-Z a-z 0-9 _ . : @ / -` are the characters Strapi's own keys use, with no whitespace:

- With the flag on, a key with any other character is never written.
- With the flag off, a key with any other character is still written, non-ASCII keys included, unless it is an ASCII key whose letters and digits alone match a two-factor policy key (for example `core admin security settings`). The admin reads its two-factor policy by exact key (`mfa/admin-store.ts`), so a similar row is never taken for it if the flag is turned on later.
- A key within those characters is compared lowercased with the protected keys, which is the equality every supported collation gives, and skipped on a match.

The configuration stream logs one warning listing the skipped keys. With those, the destination keeps its own whatever the caller passes. So with the flag off, a transfer behaves as before except for those skipped keys and the two two-factor policy keys, which exist only on an install that ran the flag.

### Rollbacks

This local Strapi destination provider automatically provides a rollback mechanism on error.

For Strapi data, that is done with a database transaction wrapped around the restore and the insertion of data and committing on success and rolling back on failure.

For Strapi assets (ie, the media library files) this is done by attempting to temporarily move the existing assets to a backup directory to `uploads_backup_{timestamp}`, and then deleting it on success, or deleting the failed import files and putting the backup back into place on failure. In some cases of failure, it may be impossible to move the backup files back into place, so you will need to manually restore the backup assets files.

### Restored file rows

Each asset is uploaded with the destination's upload provider. The source's `provider_metadata` is not passed to it, since it describes where the source stored the asset. With `restoreMediaEntitiesContent`, the restored file row, or the format of it, then gets the destination's `url`, `provider` and `provider_metadata`, or no `provider_metadata` when the destination provider sets none, so a later replace or delete finds the asset the destination stored.

Note: Because of the need for write access, environments without filesystem permissions to move the assets folder (common for virtual environments where /uploads is mounted as a read-only drive) will be unable to include assets in a transfer and the asset stage must be excluded in order to run the transfer.
