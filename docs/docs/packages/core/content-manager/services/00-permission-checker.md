---
title: Permission Checker
description: 'Service that enforces access control by checking permissions and sanitizing user actions.'
---

# Permission Checker

## Overview

The **Permission Checker** is a service in Strapi that helps enforce access control policies by verifying user permissions for various actions on content entities. It provides methods to check, sanitize, and validate user actions based on their permissions.

## Features

- **Permission Checking**: Verify whether a user has the necessary permissions for a specific action.
- **Sanitization**: Remove unauthorized fields from input and output data.
- **Validation**: Ensure that queries and input data comply with permission rules.
- **Query Enforcement**: Modify queries to include permission constraints automatically.

## Actions Supported

The service defines the following actions:

```ts
const ACTIONS = {
  read: 'plugin::content-manager.explorer.read',
  create: 'plugin::content-manager.explorer.create',
  update: 'plugin::content-manager.explorer.update',
  delete: 'plugin::content-manager.explorer.delete',
  publish: 'plugin::content-manager.explorer.publish',
  unpublish: 'plugin::content-manager.explorer.publish',
  discard: 'plugin::content-manager.explorer.update',
} as const;
```

## Usage

### Instantiating the Permission Checker

To use the permission checker, retrieve it from the **content-manager** plugin:

```ts
const permissionChecker = strapi
  .plugin('content-manager')
  .service('permission-checker')
  .create({ userAbility, model });
```

- `userAbility`: The user's ability object containing their permissions. Accessed on the request context object: `ctx.state.userAbility`
- `model`: The content type model for which permissions are checked.

### Checking Permissions

#### `can.<action>()`

Determines if the user **has** permission to perform a specific action.

```ts
if (permissionChecker.can.create()) {
  console.log('User can create content');
}
```

#### `cannot.<action>()`

Determines if the user **does not** have permission to perform a specific action.

```ts
if (permissionChecker.cannot.delete()) {
  throw new errors.ForbiddenError('User is not allowed to delete content');
}
```

### Sanitization Methods

#### `sanitizeOutput(data, { action })`

Cleans output data based on permissions.

```ts
const sanitizedData = permissionChecker.sanitizeOutput(entity);
```

`sanitizeOutput` also sanitizes the populated relations, at any depth, with the user's read permissions on the related content type (see [Related entries](#related-entries)).

#### `sanitizeQuery(query, { action })`

Cleans a query before execution.

The admin sanitizer also drops the database query engine keys `where`, `data`, `select`, `orderBy`, `offset` and `groupBy`, at the root of the query and inside `populate`. A client cannot send these keys through the sanitized query.

This does not make the sanitized query safe for any database call. `filters`, `sort` and `fields` are checked against the model the permission checker was created for, and a filter key that is not an attribute of that model is kept. If you pass the query to a call on another model (for example the history version model, whose `data` column holds a copy of the entry), such a key filters on that model's columns. Build the params of that call explicitly.

```ts
const safeQuery = permissionChecker.sanitizeQuery({ page: '1', pageSize: '10' });
```

For the read action, `sanitizeQuery` also sanitizes the relation filters and sorts with the user's read permissions on the related content types (see [Related entries](#related-entries)). Other actions don't grant access to the related entries, so their relation filters are kept as they are.

#### `sanitizeInput(action, data, entity)`

Cleans input data before saving.

```ts
const sanitizedInput = permissionChecker.sanitizeInput('create', inputData);
```

#### `sanitizeCreateInput(data)`

Shortcut for sanitizing create input.

```ts
const sanitizedCreateData = permissionChecker.sanitizeCreateInput(inputData);
```

#### `sanitizeUpdateInput(entity) => (data)`

Shortcut for sanitizing update input.

```ts
const sanitizedUpdateData = permissionChecker.sanitizeUpdateInput(existingEntity)(inputData);
```

### Validation Methods

#### `validateQuery(query, { action })`

Ensures a query is valid based on permissions.

```ts
const validatedQuery = permissionChecker.validateQuery({ page: '1', pageSize: '10' });
```

#### `validateInput(action, data, entity)`

Ensures input data is valid before saving.

```ts
permissionChecker.validateInput('update', inputData, existingEntity);
```

### Query Enforcement

#### `sanitizedQuery.<action>(query)`

Modifies queries to enforce permissions automatically.

```ts
const securedQuery = permissionChecker.sanitizedQuery.read({ sort: 'createdAt:desc' });
```

The sanitized query is meant for reads and lookups. It rewrites `filters`, `sort`, `populate` and `fields`, adds permission conditions and drops the raw database keys listed above, but passes other query keys (such as `status`, `locale` or `plugins`) through unchanged. Never spread it into Document Service write params (`create`, `update`, …) next to `data`. Pick the params the call needs explicitly instead:

```ts
// ❌ any other key from the request query ends up in the write params
documentManager.create(model, { data: sanitizedBody, ...sanitizedQuery, locale });

// ✅
documentManager.create(model, { data: sanitizedBody, locale, populate });
```

## Related entries

A user who can read a content type doesn't always have permission to read the types it relates to. The read rules of a related type apply to its entries wherever they appear: in a populated relation, a relation filter or a relation sort. The logic lives in `services/utils/related-permissions.ts`. It gets the rules of each related type from `readRules`, which a checker created for that type exposes.

Only content types shown in the Content Manager have Content Manager read permissions, so only relations to them are sanitized. Relations to hidden types (for example review workflow stages, or types with `pluginOptions['content-manager'].visible: false`) are kept as they are. Relations to admin users keep only the fields the admin permissions manager allows.

### Populated relations

- If the user can't read the related type, a related entry keeps only `id`, `documentId`, `locale`, `publishedAt`, `updatedAt` and `__type` (the type of a polymorphic entry).
- If the read rules have no conditions, a related entry keeps the fields the rules grant.
- If the read rules have conditions (for example "is creator"), the attributes the conditions use are loaded for the related entries, with one query per batch of 500 ids. Only the rules that match an entry grant its fields. An entry that no rule matches, that isn't found or that has no `id` keeps only the identifying fields above.
- A readable entry keeps the identifying fields above too, so it never has fewer of them than an entry the user can't read.
- Relation counts are kept as they are.

### Relation filters

- A filter on the identity of the related entries (`id`, `documentId`, `$null`, `$notNull`, or a plain id) is always kept, because the identity of every related entry is returned anyway.
- On other fields, the filter is removed if the user can't read the related type, and a filter on a field that no rule grants is removed silently, like any other filter on a field the user can't read.
- With conditions, the filter applies through each rule that grants every field it uses, restricted to the entries that rule matches. A rule without conditions that grants all the fields applies to every entry. So a filter can't match a related entry on a value the user can't read on it.
- Under `$not`, the filter is kept only when a rule without conditions grants all its fields. Otherwise an entry missing the condition's value (for example an entry without creator) would make a right guess and a wrong guess return different results.
- Relation filters are replaced by per-call random placeholders while the rest of the filters are traversed, so the read conditions added to them are not traversed again. A filter value sent by a client can't match a placeholder.

### Related entries loaded on their own

`sanitizeReadEntries(entries)` sanitizes entries of the checker's model that were loaded without the attributes the read conditions use, with the same rules as populated relations. Callers that load related entries themselves use it (or `sanitizeEntriesWithReadRules` in `services/utils/read-entries.ts` inside the Content Manager): the relation picker, history, and the non localized fields of the i18n plugin. `sanitizeOutput` must not be used for such entries: without the attributes the conditions use, an "is creator" rule strips the user's own entries, and a custom condition that matches a missing value (`$ne`, `$nin`) can grant fields.

### Client sorts and filters on entries loaded without the read conditions

When the read rules of a type have conditions, a sort or filter checked against the fields of every rule could order or match entries on values the user can only read on other entries:

- The relation picker (`findAvailable`) ignores a client `sort` and `filters` in that case, and sorts on the main field when a rule without conditions grants it. The `_q` search is applied per rule.
- The bulk find for validation keeps a root sort only on the fields that the rules without conditions grant, as it already does for relation sorts.

### Relation sorts

A relation sort is kept only on the fields that the rules without conditions grant, at every depth. A relation sort that is left without a field (because a nested relation sort was removed) is removed too.

### Localized related types

The i18n plugin adds a `locale $in [...]` condition to every permission on a localized type. A rule whose only condition is a locale scope that lists every locale of the application counts as a rule without conditions. A super admin can therefore sort and filter on localized related types. A scope on some locales only stays a condition, checked on each entry, so for those roles sorts and `$not` filters on the related type are removed.

## Exported Service

```ts
export default ({ strapi }: { strapi: Core.Strapi }) => ({
  create: createPermissionChecker(strapi),
});
```

## Example Usage in Strapi

```ts
const canCreate = strapi.plugin('content-manager').service('permission-checker').can.create();
if (!canCreate) {
  throw new errors.ForbiddenError('User does not have permission to create content');
}
```
