---
title: RBAC
description: How RBAC work with documents in the content-manager
tags:
  - rbac
---

:::note
This is not a detailed breakdown of permissions within strapi, if you're looking for this you should look at [Permissions Intro](../admin/permissions/00-intro.mdx).
:::

Each document's permission's object will contain `properties.fields` which is an array of strings, we can use these to understand which properties can be created / updated etc. Via the subject of the permission.

```json
// An example permission object
{
  "id": 666,
  "action": "plugin::content-manager.explorer.create",
  "actionParameters": {},
  "subject": "api::article.article",
  "properties": {
    "fields": ["short_text", "blocks", "single_compo.name", "single_compo.test", "dynamiczone"]
  },
  "conditions": []
}
```

The above permissions relate to what fields the user can create on the article content-type. The list of fields are their names in the schema, not their labels (which can be overridden in the EditViewSettings), components are dot separated paths where the component name will be the first part of said path, repeatable components **will not** have indexes in the path and finally, in dynamic zones all fields are always allowed.

## DocumentRBAC Component

The `DocumentRBAC` component wraps the ListView & EditView pages providing

- if a user can `create/read/update/delete/publish` a document at all
- the list of fields for each action
- a utility function to check if a user `canAction`

```ts
interface DocumentRBACContextValue {
  canCreate?: boolean;
  canCreateFields: string[];
  canDelete?: boolean;
  canPublish?: boolean;
  canRead?: boolean;
  canReadFields: string[];
  canUpdate?: boolean;
  canUpdateFields: string[];
  canUserAction: (
    fieldName: string,
    fieldsUserCanAction: string[],
    fieldType: Attribute.Kind
  ) => boolean;
  isLoading: boolean;
}
```

:::note
Because the `useRBAC` hook fetches data from the API to check against `conditions` of a permission, we optionally have the `isLoading` returned in case a component needs to await this.
:::

Using all this information, we can disabled & hide fields in the application based on the user's permissions.

## uid routes

`POST /content-manager/uid/generate` and `POST /content-manager/uid/check-availability` compare a value with the uids stored in `contentTypeUID`, so they need the permission to create or update that content type's entries. A role that can only read it, or that can only edit other content types, gets 403.

## Single types nobody created yet

`GET /content-manager/single-types/:model` answers 404 to every user who can read the single type when it has no entry at all. When an entry exists, but none the user can read matches the requested locale or status (another locale or status, or read conditions such as `admin::is-creator`), only a user who can create it gets an empty `data` with the entry's metadata; the others get 403. A reader limited by locales or conditions can therefore tell "nothing exists" (404) from "something exists that they cannot read" (403). No content, id or locale is sent.

For that 404, the edit view shows the form to a user who has a create permission on the single type, in any locale (a permission on no field does not count, as on the server), so they can create it. Others get an empty state ("This entry has not been created yet.").

## Component view configuration

`GET` and `PUT /content-manager/components/:uid/configuration` need the `plugin::content-manager.components.configure-layout` permission ("Configure Layout" for components), like the component configuration page of the admin panel. A role without it gets 403. The edit view of a document doesn't use these routes: it reads the configurations of the components it shows from `GET /content-manager/content-types/:uid/configuration`.
