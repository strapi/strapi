---
title: Admin form extensions
description: 'How a plugin adds fields to the role, user, API token, Media Library folder, Media Library file and release forms, checks and saves their values, and makes some roles read-only.'
status: draft
review_notes:
  - New experimental API, written with the code; needs a maintainer review.
tags:
  - backend
  - frontend
  - public-api
---

Plugins can add their own fields to six admin forms: roles (create, edit, duplicate), users (invite, edit), content API tokens (create, edit), Media Library folders (new folder, rename), Media Library files (the asset details drawer) and releases (create, edit, create from skipped entries). The admin sends their values under `plugins.<pluginId>` in the request body. Core hands them to the plugin and stores none of them. A plugin uses both parts:

- the admin part renders the fields: [`admin/src/core/apis/FormFields.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/core/apis/FormFields.ts);
- the server part checks and saves the values: [`server/src/services/form-extensions.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/server/src/services/form-extensions.ts).

Both APIs are experimental, hence the `unstable_` prefix: they can change in a minor release.

## Adding fields

Like `app.widgets.register`, a plugin adds fields in its admin `register`, with a list or a reducer of the form's fields:

```tsx
app.formFields.unstable_register('role', [
  {
    pluginId: 'my-plugin',
    Component: ({ value, onChange, disabled, entityId, copyOf, error }) => (
      <TeamsSelect value={value} onChange={onChange} disabled={disabled} />
    ),
  },
]);
```

- Forms: `role`, `user`, `content-api-token` (content API tokens only), `upload-folder` (see [Media Library folders](#media-library-folders)), `upload-file` (see [Media Library files](#media-library-files)), `release` (see [Releases](#releases)). Adding the same plugin id twice to a form throws.
- `Component` renders on a row of its own, at the end of the role details, the user roles and the token details, and in a section of its own below the release mode in the release drawers. It gets:
  - `value` and `onChange`: the plugin's value, sent as `plugins.<pluginId>`. It is `undefined` until the component changes it, also on edit: core answers never contain plugin values, so the component loads them from `entityId`. After a successful save on an edit form, the form sets it back to `undefined` and remounts the field, so the component loads its saved values again when it mounts. Role and token create open the edit page with fresh fields; the user invite keeps its fields, disabled, until the modal closes. Load them in the component, not through `onChange`, which would mark the form as changed. `onChange` stays the same function while the field is on screen, so an effect can list it in its dependencies.
  - `disabled`: true when the form cannot be edited, for example without the update permission. The release drawers only open for users who can save, so it is always false there: a plugin that locks its value, for example the scope of a release created inside a space, disables its own field.
  - `entityId`: the edited entity, `undefined` when the form creates one. On edit it is set from the field's first render, so the component can load its values when it mounts. When the edited entity cannot be loaded, the page shows an error and the field does not mount. On role duplicate it is `undefined` too: plugin values start empty.
  - `copyOf`: the entity a create starts from, only when creating a release from skipped entries, where it is the source release id. `undefined` everywhere else.
  - `error`: the server error at `plugins.<pluginId>`, a string or an object of errors by path. Render it: on the role and token pages, a refused save shows its validation errors on the fields only, without a notification.
  - `replacedFields`: the core fields the plugin replaces, see below. It is empty for a plugin that replaces none.
- `replaces` (optional, user forms only; registering it on another form throws): `['roles']` hides the core roles field. Only one plugin can replace a field: registering a second one throws. The component shows it instead, and sets it with `replacedFields.roles.onChange`. The admin then sends the roles as the component sets them, even none: the server checks the roles that `beforeSave` returns, and its error comes back as `replacedFields.roles.error`.

On role edit, the page saves the permissions before the name, the description and the plugin values. When the server refuses the plugin values, the new permissions stay saved, as they do today when it refuses the name. A plugin that must block a permission change guards `PUT /admin/roles/:id/permissions` itself, because the form extension steps do not run there. The page then stops when that request fails, before the role update, so nothing is saved.

Types: `unstable_FormFieldsArgs`, `unstable_FormFieldsForm` and `unstable_FormFieldsProps` from `@strapi/admin/strapi-admin`.

## Adding params

Like `contentAPI.addInputParams` (read [HTTP request path](../../../architecture/06-http-request-path.md)), keys are param names, here the plugin ids under `plugins`:

```ts
import { errors, z } from '@strapi/utils';
import type { unstable_FormExtensionsService } from '@strapi/admin/strapi-server';

const formExtensions = strapi.service('admin::form-extensions') as unstable_FormExtensionsService;

formExtensions.unstable_addInputParams('role', {
  'my-plugin': {
    schema: z.object({ teams: z.array(z.string()).min(1) }),
    validate: async ({ values, entityId, ability }) => {
      // throw new errors.ValidationError('...') to refuse the save, for example when
      // ability.can('plugin::my-plugin.teams.assign') is false
    },
    beforeSave: async ({ values, data, entityId, user }) => data,
    afterSave: async ({ values, entityId, user }) => {
      // store the values in the plugin's own tables
    },
  },
});
```

- Forms: `role`, `user`, `content-api-token` (content API tokens only), `upload-folder`, `upload-file`, `release`. A plugin calls it in `register` or `bootstrap`. Adding the same plugin id twice to a form throws.
- Types: `strapi.service()` returns an untyped service, so cast it as above. `unstable_FormInputParam`, `unstable_FormContext` and `unstable_ExtensibleForm` are exported too.
- `schema` (optional): a Zod schema, or a synchronous factory that gets Strapi's Zod and returns one; core calls it once, when the param is added. Anything else, such as `null` or a factory that returns nothing, throws when the param is added. It checks the values when the body has them, and can be async (an async `refine` or `transform`). Errors answer 400 with a path under `plugins.<pluginId>`, also a `ValidationError` that an async `refine` throws. Without a schema, the plugin takes no values: a body with values for it answers 400 at `plugins.<pluginId>`, so core never hands unchecked JSON to the other steps. The steps below get the values with the type the schema returns when `schema` is a schema (`z` from `@strapi/utils`) or a factory with a typed parameter. Values are `undefined` when the body has none.
- `validate` (optional): checks that need more than the shape, such as the database. It runs before core checks, also when the body has no values for the plugin, so a plugin can refuse a save it does not allow. Throw a `ValidationError` to answer 400: returning a value, such as `false`, refuses nothing, so core treats it as a plugin bug and answers 500. Its errors go under `plugins.<pluginId>`, like the schema's: without field errors in its details, core adds one at `plugins.<pluginId>`; field errors keep their message, and their path is put under `plugins.<pluginId>`, so `['teams']` answers `plugins.<pluginId>.teams`. Paths are relative to the plugin: a plugin cannot set an error on a core field. The admin shows them on the plugin's field. Core keeps the other details, such as a `code`. The same goes for `beforeSave`. Other Strapi errors answer as they do in any controller, not under `plugins.<pluginId>`, so the admin does not show them on the plugin's field: a `PolicyError` answers 403 with its message, a `NotFoundError` 404 with its message, a `ForbiddenError` 403 with the message `Forbidden` only, an `ApplicationError` 400 with its message, and any other error 500.
- `beforeSave` (optional): returns the core values that core then checks and saves. Returning anything but an object is a plugin bug and answers 500. With several plugins, each one gets what the previous one returned. For example, a plugin that manages user roles per space merges the roles of the current space with the roles the user holds elsewhere: the form can send no role for the space, and core still requires one role at least once merged. On user update, `data` can hold the new `password` in plain text: never log or store it.
- `afterSave` (optional): runs once core has saved the entity, with its id. It does not run when core saved nothing. Any error it throws, a `ValidationError` included, answers 500: every check passed before the save. On create, core then deletes the new entity, so the client can send the request again; on update, the entity stays saved. Every plugin's `afterSave` runs even when another one fails. The client gets a generic 500; the server log has a line for each plugin that failed, with its error and stack.
- `validate` and `beforeSave` must not write anything. Core checks after them can still refuse the request (validation, unique names and emails, the EE seat limit, the last Super Admin), and the plugin is not told. Store values in `afterSave`, which runs only once core has saved.
- `ability` is what the request may do: the admin user's permissions or, with an admin token, the token's own permissions, which can be narrower than its owner's. Authorise with it (`ability.can(action)`), not with `user.roles`.
- `user` is the admin user who sends the form. With an admin token, it is the token's owner. `user` and `ability` are always set: every route that runs the plugin steps requires an authenticated admin.
- `entityId`: on update, the id of the entity core matched, a number, in every step; on create, it is missing in `validate` and `beforeSave`, and `afterSave` gets the saved id.
- `copyOf`: the id of the entity a create starts from, as core matched it, in every step. Only creating a release from skipped entries sets it, to the source release id; it is missing everywhere else.

## What core does on a save

1. On update, reads the route id: anything but plain digits, such as `7e0` or `0x0A`, answers 404, and so does an id larger than an integer column holds (2147483647), which fails the query on Postgres. It then checks that the entity exists (404) and, for roles, that it is not the Super Admin role (400). Plugin steps run only after these checks, with that id.
2. Takes `plugins` out of the body, so core's own validation never sees it. A body that is not an object, such as an array, skips the plugin steps and goes to core's validation as sent, which refuses it.
3. Before any plugin code runs, refuses a `plugins` value that is not an object (400, path `plugins`), a key that no plugin added to the form (400, path `plugins.<key>`), and values for a plugin that added no schema (400, path `plugins.<pluginId>`). `plugins: {}` and `plugins: null` mean no values. A plugin value of `null`, as in `plugins: { myPlugin: null }`, is a value: it goes to the schema, which accepts it only with `.nullable()`, and a plugin without a schema answers 400.
4. For each plugin of the form, in the order they were added: `schema`, then `validate`.
5. Runs every `beforeSave`.
6. Runs its own checks on the values `beforeSave` returned, as without plugins: validation, trimming on API tokens, lowercasing of user emails, unique names and emails, and on EE user update the seat limit when the user is activated, read from the user as it is after the plugin steps. On EE user create, the seat limit is checked first, before the plugin steps, and again here. Plugin steps get the values before this step, so with the email or token name as sent. On API token create, plugins get the body as sent, and core keeps only its own fields afterwards.
7. Saves, then runs every `afterSave`. On create, when one fails, deletes the new entity.

A plugin's `validate` runs on every request of its form that passes steps 1 to 3, also without values, and can refuse it. Requests that core refuses before, such as a body that is not an object, a refused `plugins` value or, on EE user create, a full seat limit, never reach it.

These rules hold with or without a plugin, and `tests-next/api/tests/core/admin/admin-form-extensions-no-plugin.api-test.ts` checks the six routes when no plugin added params: a route id that is not plain digits, or is above 2147483647, answers 404; a missing entity answers 404 whatever the body; the Super Admin role answers its own error before the body is checked; `plugins: {}` and `plugins: null` are accepted; any other `plugins` value answers 400 with a path under `plugins`, on API token create too.

The save and the `afterSave` steps are not one transaction: if an `afterSave` throws on update, the entity stays saved and the request answers 500. On create, core deletes the new entity with its usual delete, as `DELETE` on its route would; if that delete fails too, the server log says so and the entity stays. Listeners and audit logs therefore see a create followed by a delete for a request that answered 500. The delete emits `role.delete`, `admin-user.delete` or `token.delete` on the event hub, which a plugin can listen to for clean-up. Users also emit `user.delete`, which is deprecated. Values an `afterSave` stored before the failure stay, the failing plugin's included: a plugin that stores rows per entity removes them when the entity is deleted. Keep the checks in `schema` and `validate` so that `afterSave` rarely fails. Inside a transaction, core could no longer retry a deadlock on its own, for example between two admins changing the roles of users who share one.

Plugin errors come first: a body with both plugin and core errors answers with the plugin ones.

The steps run in the controllers of the CE and EE role, user and content API token routes, of `POST /upload/folders`, `PUT /upload/folders/:id` and `PUT /upload/files/:id`, and of the release routes of `@strapi/content-releases`, below. Core answers never contain plugin values: on edit, a plugin loads its own values from the entity id.

Form extensions are not an access-control hook: only the role, user, content API token and Media Library folder create and update routes, the Media Library file update route, and the release create, create from skipped entries and update routes, run them. Everything else skips the plugin steps. For example, and this list is not complete:

- users created or changed elsewhere: the first admin registration, accepting an invite, forgot and reset password, the `admin:create-user` CLI command, SSO auto-registration in EE, and EE seat enforcement, which deactivates users;
- roles created at bootstrap;
- `PUT /admin/users/me` (the user's own profile);
- `PUT /admin/roles/:id/permissions` (role permissions);
- API token regenerate, and admin tokens;
- deletes of roles, users and tokens;
- Media Library folders moved with `POST /upload/actions/bulk-move`, created by the folder service from other code, or deleted;
- Media Library files uploaded, replaced, deleted, changed with `POST /upload/actions/bulk-update`, or moved with `POST /upload/actions/bulk-move` (drag and drop in the Media Library uses it), and files changed by the upload service from other code or through the content API.

A plugin that needs values for every user handles the users created elsewhere itself, for example with a default.

## Media Library folders

The `upload-folder` form is the dialog of the Media Library that creates a folder ("New folder") or renames one. Plugin fields render below the folder name.

- The component gets `parentFolderId` too: the folder the new folder goes in, or the renamed folder's parent, `null` for Home. `entityId` is the renamed folder, `undefined` on create. A plugin uses `parentFolderId` to show a value the folder inherits, for example a subfolder that follows its top-level folder.
- `disabled` is true while the request runs. The dialog closes after a save, so `value` starts `undefined` each time it opens.
- Rename: the save button turns on once the name or a plugin value changes, so a plugin can change its value without a new name.
- Closing the dialog asks to confirm once the name or a plugin value changed. A component that sets a default value with `onChange` when it mounts therefore marks the dialog as changed: show the default and leave `value` undefined instead.
- Errors at `plugins.<pluginId>` show on the plugin's field. A plugin without a field in the dialog has its errors under the name, until the name or a plugin value changes. Other errors still show under the name, as without plugins.
- The dialog keeps its own state instead of the admin `Form`, and renders the fields with `unstable_PluginFormFields` from `@strapi/admin/strapi-admin`. Core code with such a form can use it too: it takes `form`, `values` (by plugin id), `errors` (the server errors under `plugins`, by plugin id), `onChange(pluginId, value)`, `disabled`, `entityId` and `parentFolderId`, and renders nothing when no plugin added fields to the form.

On the server, the steps get the body without `plugins`, so `beforeSave` gets `data` with `name` and `parent` (create), and on rename the `name` and `parent` the admin sends. The dialog sends the folder's parent on every rename, as it did before plugins, so a plugin that handles a move differently compares `parent` with the stored folder, which it loads from `entityId`. `validate` gets no `data`: a plugin that checks the parent folder, for example to refuse a value a subfolder must inherit, does it in `beforeSave`. On create, when an `afterSave` fails, core deletes the new folder with the folder service, which emits `media-folder.delete`.

`beforeSave` changes only `name` and `parent`: core validates the folder after it, and any other key answers 400. To save a value of its own in the same insert, a plugin uses a `beforeCreate` lifecycle on `plugin::upload.folder`, which runs after `beforeSave`. It reads its values from the request, which core has checked by then, and checks the route as for [Save as copy](#save-as-copy), since folders are created elsewhere too. `afterSave` is a second write. `folder-form-extensions.test.api.ts` checks this order.

The steps run on every request to these routes, also when no plugin field was shown: with the `useLegacyMediaLibrary` feature flag, the legacy folder dialog creates and edits folders without plugin fields, and API clients can leave `plugins` out. A plugin treats missing values as "no field was shown", for example with a default, rather than refusing the save.

Without a plugin, the folder routes answer as before, except:

- `plugins: {}` and `plugins: null` are accepted; another `plugins` value answers 400 with a path under `plugins` instead of `this field has unspecified keys: plugins`;
- `PUT /upload/folders/:id` for a folder that does not exist, or an id that is not plain digits, answers 404 before the body is checked: before, an invalid body answered 400.

`folder-form-extensions.test.api.ts` checks these answers against develop's.

### Save as copy

"Save as copy" in the crop editor uploads a new file. The admin now sends `fileInfo.copyOf`, the id of the copied file, so a plugin can give the copy the original's settings, for example its space. No form extension runs: the copy is a plain `POST /upload/files`.

- Core checks `copyOf` when it is set, and saves nothing when the check fails: it must be the id of an existing file, else 400 at `fileInfo.copyOf` with the message `FileToCopyNotFound`, a code the admin translates, and the user must be able to read that file, with the conditions of their read permission such as "is creator", else 403. The checks are database queries, so query scopes apply: a file a scope hides counts as missing. Core does not save it, and the answer is the same as without it.
- A plugin reads it from the request, after core checked it, for example in a `beforeCreate` lifecycle of `plugin::upload.file`. Read it on `POST /upload/files` only: other routes that create files do not check it. `fileInfo` comes as a JSON string in the multipart body; core also accepts it as an object, or a list whose first item it uses:

```ts
strapi.db.lifecycles.subscribe({
  models: ['plugin::upload.file'],
  async beforeCreate(event) {
    const request = strapi.requestContext.get()?.request;
    if (request?.method !== 'POST' || request.path !== '/upload/files') {
      return;
    }

    const raw = request.body?.fileInfo;
    const first = Array.isArray(raw) ? raw[0] : raw;
    const copyOf = (typeof first === 'string' ? JSON.parse(first) : first)?.copyOf;
    // copyOf: the copied file's id as sent, a number or a string of digits
  },
});
```

- Only `POST /upload/files` checks it. Other upload routes, the content API included, accept `copyOf` and drop it, as before.

## Media Library files

The `upload-file` form is the asset details drawer of the Media Library, which also opens from a media field of the Content Manager. Plugin fields render at the end of its form, below "Alternative text". The legacy Media Library (`useLegacyMediaLibrary` feature flag) has no plugin fields.

- `entityId` is the file. The component gets `parentFolderId` too: the folder picked in "Location", `null` for Home. It follows the select before save, so a plugin can show a value the file takes from its folder.
- `disabled` is true when the drawer's fields are: without the update permission, for a read-only file, and while the request runs.
- The save button turns on once a plugin value changes, also with no other change, and closing the drawer asks to confirm, as for the other fields. A component that sets a default value with `onChange` when it mounts therefore marks the drawer as changed: show the default and leave `value` undefined instead. `onChange(undefined)` removes the plugin's value, so the drawer is no longer changed by it.
- After every save, also one that sent no plugin value, the field remounts with `value` `undefined`, and loads its saved values again from `entityId`.
- Errors at `plugins.<pluginId>` show on the plugin's field, not in the drawer's error message. The errors of a plugin without a field in the drawer, and other errors, show in the drawer's error message, as without plugins.

The drawer sends `plugins` only once a plugin set a value, in the multipart body of `PUT /upload/files/:id`, as a JSON string next to `fileInfo`. Core parses both before the plugin steps, and also accepts a JSON body. `POST /upload?id=<id>` without files reaches the same update, and runs the steps too.

The steps get `entityId` from the route, after core checked that the file exists (404) and that the user can update it (403). `beforeSave` gets `data` with `fileInfo` as an object: `folder` there is where the file is saved, so a plugin that ties its value to the folder checks it in `beforeSave`. When `fileInfo` leaves `folder` out, the file stays in its folder, and core sets `folder` to that folder's id (`null` for Home) before the steps. A hand-written body can send `folder` as a string. `validate` gets no `data`. Core validates `fileInfo` after `beforeSave`, as without plugins: unknown keys are dropped, and a folder that does not exist answers 400. Core does not delete the file when an `afterSave` fails: the update stays.

Without a plugin, `PUT /upload/files/:id` answers as before, except:

- `plugins: {}` and `plugins: null` are accepted as before; another `plugins` value answers 400 with a path under `plugins`, where it was dropped before;
- an id that is not plain digits, or above 2147483647, answers 404 before the file is read, as on the folder routes. A query on such an id fails on Postgres.

`file-form-extensions.api-test.ts` checks these answers.

## Releases

The `release` form covers `POST /content-releases`, `POST /content-releases/:id/create-from-skipped-entries` and `PUT /content-releases/:id`, which need the Releases feature (EE).

- On update, and for the source release when creating from skipped entries, the route id is checked as above: anything but plain digits, an id above 2147483647 or a missing release answers 404 before the plugin steps. Core's other checks on the release, such as refusing to change one that already ran, run after them, inside the save: `validate` and `beforeSave` can run for a request core then refuses, so they must not write.
- On both creates, `entityId` is missing in `validate` and `beforeSave`, as on any create. Creating from skipped entries passes the source release id as `copyOf`, to the server steps and to the field, so a plugin can check or preselect a value from the release the entries come from.
- When an `afterSave` fails on create, core deletes the new release with the release service, as `DELETE /content-releases/:id` would, with the entries carried over from skipped ones. Audit logs see a `release.create` and then a `release.delete`.
- The drawers send `plugins` only once a plugin field changed. A refused save shows the API's error in a notification, and its field errors on the fields, as on the user invite.
- `plugins` sent to any other release route answers as before.

## Read-only roles

A plugin can make some roles read-only, with a reason the admin shows:

```ts
formExtensions.unstable_addReadOnlyReasons('role', {
  'my-plugin': async ({ entityId, user }) =>
    (await isShared(entityId)) ? 'Shared roles are edited in the Control center.' : null,
});
```

- The `role` and `release` forms take reasons (see [Read-only releases](#read-only-releases)); other forms throw. Adding the same plugin id twice throws.
- The function gets the role's `entityId` (its id, a number), and the admin `user` and `ability` of the request, as the other plugin steps do. It returns the reason, a string written for the admin user, or `null` or `undefined` to leave the role editable. Core trims the reason, and an empty or blank one counts as no reason. Anything else, or an error, is a plugin bug and answers 500, and since it runs for every role of `GET /admin/roles`, every screen that lists roles fails with it. With several plugins, the first reason, in the order they were added, wins. Core calls it once per role on each request, all at once. A plugin that queries the database for each role should load what it needs once per request and reuse it, for example cached on the request context (`strapi.requestContext.get()`); the function has no list of ids to batch with.
- `GET /admin/roles` and `GET /admin/roles/:id` add `readOnly: true` and `readOnlyReason` to the roles that have a reason. Other roles, and every role when no plugin adds a reason, are answered as before.
- Core refuses `PUT /admin/roles/:id`, `PUT /admin/roles/:id/permissions`, `DELETE /admin/roles/:id` and `POST /admin/roles/batch-delete` for a read-only role with a 400 whose message is the reason. It runs after core's checks on the role itself, so a missing role, the Super Admin role and, for deletes, a role still assigned to users answer as before, and before the plugin steps, so `validate` and `beforeSave` never run for a read-only role. A batch with one read-only role deletes nothing.
- The admin shows a read-only role with "View" instead of "Edit" in the list, without "Delete", and opens it as "View a role": the form is disabled, as for the Super Admin role, and the reason shows above it. Duplicating it is still possible. Opening it needs `roles.update`, as for any role: a user with only `roles.read` sees it in the list but cannot open it. This is on purpose, to keep one rule for every role.
- Like the rest of this page, it is not an access-control hook: it covers these routes only. Code that changes roles through the role service, the database, or another route does not ask for reasons, for example the stage permissions of review workflows, which add role permissions through the role service.

## Read-only releases

A plugin can make some releases read-only the same way, for example a release managed from another place:

```ts
formExtensions.unstable_addReadOnlyReasons('release', {
  'my-plugin': async ({ entityId, user }) =>
    (await isManagedElsewhere(entityId, user)) ? 'Managed from the Control center.' : null,
});
```

- The function gets the release's `entityId` and follows the rules of read-only roles above: a trimmed string reason, `null` or `undefined`, the first plugin wins, and anything else answers 500.
- `GET /content-releases` (each release of the page) and `GET /content-releases/:id` add `readOnly: true` and `readOnlyReason` to the releases that have a reason.
- Core refuses `PUT /content-releases/:id`, `DELETE /content-releases/:id`, `POST /content-releases/:id/publish` and `POST /content-releases/:id/create-from-skipped-entries` for a read-only release with a 400 whose message is the reason. The route id is checked first, so a bad id or a missing release answers 404 as before, and on update and create from skipped entries the plugin steps never run for a read-only release. Creating from skipped entries is refused because the release service carries the entries over without the action routes a plugin guards.
- Adding, removing and changing the entries of a read-only release still works: a plugin that wants to limit those flags the entries (see the [release details page](../content-releases/02-frontend/02-release-details-page.md#plugin-extensions)) and refuses the changes itself.
- A scheduled release still publishes on its date: the scheduler asks no plugin.
- The admin hides "Edit", "Delete", "Publish" and "Create release from skipped entries" on the release details page, and shows the reason above the entries. The releases list and the "Add to release" select show read-only releases as any other.

## Related

- [`@strapi/admin`](./index.md): the server part and its services.
