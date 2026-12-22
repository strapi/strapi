---
title: List columns and filters
description: 'The hooks a plugin registers to add columns and filters to the API tokens, roles, users and audit logs lists, the Media Library, the Releases list and the entries table of a release, and the API that adds badges to Media Library items.'
status: draft
review_notes:
  - New hooks, written with the code; needs a maintainer review.
tags:
  - frontend
  - public-api
---

Plugins add columns and filters to four Settings lists, `api-tokens`, `roles`, `users` and `audit-logs`, with two waterfall hooks. They work like the Content Manager list view hooks `Admin/CM/pages/ListView/inject-column-in-table` and `Admin/CM/pages/ListView/inject-in-filters`. The lists run them with [`useSettingsListExtensions`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/hooks/useSettingsListExtensions.ts). With no handler, the lists are unchanged.

Both hooks are experimental, hence the `unstable_` prefix on their names and on the exported types (`unstable_InjectSettingsListColumnsArgs`, `unstable_InjectSettingsListFiltersArgs`, `unstable_InjectableSettingsListHeader`, `unstable_InjectableSettingsListFilter`, `unstable_InjectableSettingsListToolbarFilter`, `unstable_SettingsListToolbarFilterProps`), and on `unstable_SettingsListToolbarSelect`. They can change in a minor release.

## Columns

`Admin/Settings/pages/ListPage/unstable_inject-column-in-table` gets `{ list, displayedHeaders }` and returns it. A plugin adds, moves or removes headers. A header it adds renders its cell with `cellFormatter`.

```tsx
app.registerHook(
  'Admin/Settings/pages/ListPage/unstable_inject-column-in-table',
  ({ list, displayedHeaders }: InjectSettingsListColumnsArgs) => {
    if (list !== 'users') {
      return { list, displayedHeaders };
    }

    const index = displayedHeaders.findIndex(({ name }) => name === 'email');
    const team = {
      name: 'my-plugin.team',
      label: { id: 'my-plugin.users.team', defaultMessage: 'Team' },
      cellFormatter: (user) => <TeamChip user={user} />,
    };

    return {
      list,
      displayedHeaders: [
        ...displayedHeaders.slice(0, index + 1),
        team,
        ...displayedHeaders.slice(index + 1),
      ],
    };
  }
);
```

- `list` types the rows: after `list === 'users'`, `cellFormatter` gets a user.
- Give plugin headers a name no core column uses, for example prefixed with the plugin id: a header named like a core column renders the core cell.
- `label` is a string or a message descriptor. Plugin headers are never sortable: the server sorts on its own fields only.
- The hook returns the whole header list, like the Content Manager hook: a handler that drops core headers removes those columns. Keep the core headers and add yours.
- The core headers, in order: `api-tokens` `name`, `description`, `createdAt`, `lastUsedAt`; `audit-logs` `action`, `date`, `user`; `roles` `name`, `description`, `usersCount`; `users` `firstname`, `lastname`, `email`, `roles`, `username`, `isActive`.

## Filters

`Admin/Settings/pages/ListPage/unstable_inject-in-filters` gets `{ list, displayedFilters }` and returns it, as `Admin/CM/pages/ListView/inject-in-filters` does. A filter takes one of two shapes.

A filter on a field of the core model joins the list's Filters popover and is sent in `filters`, as in the Content Manager. This works on `users`, `roles` and `audit-logs`. On `roles` the popover only shows once a plugin adds a filter, and its filters apply together with the search. `api-tokens` has no popover: its route lists every token and reads no query, so the page ignores filters of this shape.

A filter the core model does not have, such as a space, uses `placement: 'toolbar'`. It renders on the right of the toolbar, like the Content Manager locale picker. The plugin gives a `Component`: core passes it `value` and `onChange` and keeps the URL in sync, and the component loads its own options with hooks, usually rendering `unstable_SettingsListToolbarSelect`:

```tsx
import { unstable_SettingsListToolbarSelect as SettingsListToolbarSelect } from '@strapi/admin/strapi-admin';
import type { unstable_SettingsListToolbarFilterProps as ToolbarFilterProps } from '@strapi/admin/strapi-admin';

const TeamFilter = (props: ToolbarFilterProps) => {
  const { data: teams, isLoading } = useGetTeamsQuery();

  return (
    <SettingsListToolbarSelect
      {...props}
      label={{ id: 'my-plugin.team', defaultMessage: 'Team' }}
      placeholder={{ id: 'my-plugin.team.all', defaultMessage: 'All teams' }}
      options={(teams ?? []).map(({ slug, name }) => ({ label: name, value: slug }))}
      isLoading={isLoading}
    />
  );
};

app.registerHook(
  'Admin/Settings/pages/ListPage/unstable_inject-in-filters',
  ({ list, displayedFilters }: InjectSettingsListFiltersArgs) => ({
    list,
    displayedFilters: [
      ...displayedFilters,
      { placement: 'toolbar', pluginId: 'my-plugin', name: 'team', Component: TeamFilter },
    ],
  })
);
```

- The value goes to the URL and the list request as `plugins[<pluginId>][<name>]`, for example `plugins[my-plugin][team]=blue`, apart from `filters`, which the server validates against the core model.
- The hook is experimental: the shape of a toolbar filter can change in a minor release.
- `unstable_SettingsListToolbarSelect` keeps a value from the URL while `isLoading` is true, and clears it once the options are loaded if no option has it (for example from an old link). Pass `isLoading` while the options load, or a value from the URL is cleared before they arrive.
- `placeholder` is the option that clears the filter. Picking an option brings a paginated list back to its first page.
- The plugin applies the value on the server. A middleware on the list route reads `plugins[<pluginId>]` and keeps it for the request, and a scope registered with `strapi.db.unstable_scopes` turns it into a `where` condition. Read [Query scopes](../database/05-query-scopes.md). The four list routes and the audit logs export drop `plugins` before they query the database.
- Attach the middleware to the routes (for example in their `config.middlewares`) rather than comparing `ctx.path`: the Users and Roles pages request `/admin/users/` and `/admin/roles/`, with a trailing slash.
- The options of the audit logs "User" filter come from `GET /admin/audit-logs/users`, which reads the authors' ids with a raw query on the join table. A scope on `admin::audit-log` does not narrow that list; a scope on `admin::user` narrows the users it then loads.
- The audit logs export streams its rows after the controller returned. It reads them in the request's async context, so a scope that reads an `AsyncLocalStorage` store or `strapi.requestContext` applies to the export as it does to the list.
- The audit logs export sends `plugins` too, but its continuation token and its audit event only cover `filters`. A plugin enforces its own scope on the server and never trusts `plugins`.
- The lists only send the values of registered dropdowns: a link with a `plugins` value no dropdown reads does not filter anything.
- The API tokens page keeps `plugins` when it sets its default sort. When a plugin filter matches no token, it says so and offers to clear the filters, instead of inviting to create the first token.

## Media Library

The Media Library page (`@strapi/upload`, not the legacy one) has two hooks of the same kind. The upload plugin creates them in its `register`, with either library. Register handlers from the plugin's `bootstrap`, which runs after every plugin's `register`. Their names are in `HOOKS` in [`packages/core/upload/admin/src/constants.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/upload/admin/src/constants.ts), and [`useListExtensions`](https://github.com/strapi/strapi/blob/develop/packages/core/upload/admin/src/pages/Assets/hooks/useListExtensions.ts) runs them. The types are exported from `@strapi/upload/strapi-admin`: `unstable_InjectMediaLibraryColumnsArgs`, `unstable_InjectMediaLibraryFiltersArgs`, `unstable_MediaLibraryTableHeader` and `unstable_MediaLibraryTableItem`.

`Admin/MediaLibrary/pages/Assets/unstable_inject-in-filters` gets `{ displayedFilters }`, empty without a plugin, and returns it. It takes the toolbar filter described above, `{ placement: 'toolbar', pluginId, name, Component }`, so the same `Component` works on both pages. The page skips any other shape, since its own filters are not `Filters.Filter`, and an entry without a React `Component` or whose `pluginId` or `name` has characters other than letters, digits, `_` and `-`, or only digits (they are read back from the URL as object keys). When two entries have the same `pluginId` and `name`, the first one wins. The page logs a console warning for each entry it skips, filters and headers alike.

- The filter sits on the right of the toolbar, before Sort, and on a row of its own on small screens.
- The page sends the value under `plugins[<pluginId>][<name>]` with both list requests, `GET /upload/files` and `GET /upload/folders`. Both routes drop `plugins` before they query the database. These routes belong to `plugin::upload`. From its server `register`, which runs before the routes are registered, a plugin finds them in `strapi.plugin('upload').routes.admin.routes` by handler (`admin-file.find`, `admin-folder.find`) and adds its middleware to their `config.middlewares`. It then applies the value with a query scope, as on the Settings lists.
- The value stays in the URL across folder navigation, search, sort and the core filters, and a link with it opens the filtered list.
- When nothing matches, the page says that no item matches the filters, and its "Clear filters" also clears the toolbar filters.
- The header's item count, the folder tree and the asset picker of the Content Manager do not read the toolbar filters.

`Admin/MediaLibrary/pages/Assets/unstable_inject-column-in-table` gets `{ displayedHeaders }` and returns it. A header has a `name`, a `label` (a string or a message descriptor with an `id`) and a `cellFormatter`, which gets the row: `{ kind: 'folder', folder }` or `{ kind: 'asset', asset }`.

```tsx
app.registerHook(
  'Admin/MediaLibrary/pages/Assets/unstable_inject-column-in-table',
  ({ displayedHeaders }: unstable_InjectMediaLibraryColumnsArgs) => {
    const index = displayedHeaders.findIndex(({ name }) => name === 'createdAt');

    return {
      displayedHeaders: [
        ...displayedHeaders.slice(0, index + 1),
        {
          name: 'my-plugin.team',
          label: { id: 'my-plugin.media.team', defaultMessage: 'Team' },
          cellFormatter: (item) => <TeamChip item={item} />,
        },
        ...displayedHeaders.slice(index + 1),
      ],
    };
  }
);
```

- The core headers, in order: `name`, `createdAt`, `updatedAt`, `size`, `actions`. Name stays first and actions last: other headers render between them, in the returned order.
- Unlike the Settings list hooks, these hooks have no `list` argument, and `cellFormatter` gets only the row.
- A header named like a core column renders the core cell. A header without a `name` or a `label`, or with a name already shown, is skipped, and a `cellFormatter` that is not a function leaves the cell empty.
- Plugin columns show in the table view from the desktop breakpoint, like the dates. The grid view and the asset picker do not show them.

### Item badges

A plugin shows a badge next to the name on each file and folder card of the grid view with `app.getPlugin('upload').apis.unstable_addItemBadge({ pluginId, useBadge })`, from its `register` or `bootstrap`. The plugin describes the badge and core draws it. Code: [`ItemBadges.tsx`](https://github.com/strapi/strapi/blob/develop/packages/core/upload/admin/src/pages/Assets/components/ItemBadges.tsx).

```tsx
import type {
  unstable_AddMediaLibraryItemBadge,
  unstable_MediaLibraryItemBadgeProps,
} from '@strapi/upload/strapi-admin';

// `apis` is `Record<string, unknown>`, so narrow the entry to its exported type
const addItemBadge = app.getPlugin('upload').apis
  .unstable_addItemBadge as unstable_AddMediaLibraryItemBadge;

const removeBadge = addItemBadge({
  pluginId: 'demo',
  useBadge({ kind, item }: unstable_MediaLibraryItemBadgeProps) {
    if (kind === 'folder') {
      return { label: 'Folder', icon: <FolderIcon /> };
    }

    return item.mime === 'application/pdf'
      ? { label: 'PDF document', text: 'PD', color: '#b72b1a' }
      : null;
  },
});
```

- `useBadge` gets `{ kind: 'file', item }` or `{ kind: 'folder', item }`. The item is the one already in the list, so a badge sends no request per card.
- `useBadge` follows the description pattern of the Content Manager, like document actions: it can call hooks, and core renders each registration in its own component.
- `useBadge` returns a description, or `null` for no badge, which leaves no gap. Any other value, such as `undefined` or `false`, is invalid. A description has a text or an icon, not both. `{ label, text, color }` draws a short text in white on a color. `{ label, icon }` draws an icon on a neutral background. `icon` is a React element, such as `<FolderIcon />`, not the component. The icon must be decorative, not focusable or interactive, because the badge is not a tab stop. `label` is the tooltip and the accessible name, already translated. It cannot be empty or only spaces.
- `text` is one or two visible characters, and an emoji counts as one. `color` is a CSS color, such as `#b72b1a`. Design system color names, `var()`, `env()` and keywords such as `inherit` are invalid. Core draws the text in white in both themes. Check that the contrast is at least 4.5:1.
- Core checks each description. An invalid description shows no badge, and core logs one console warning for each plugin, with its `pluginId`.
- Core owns the size (a 22 px circle), the alignment and the spacing. They are the same on the asset and folder cards. The badge renders after the name and the read-only lock. Badges show on the cards of the grid view only, on the Media Library page and in the media picker.
- Badges of several plugins render in the order they were registered. A call with the same `pluginId` replaces the earlier badge. The call returns a function that removes the badge. Add badges from `register` or `bootstrap`: the list reads the badges when it renders, so a badge added or removed later shows at the next render.
- The types are exported from `@strapi/upload/strapi-admin`: `unstable_MediaLibraryItemBadgeProps` for the props, `unstable_MediaLibraryItemBadgeDescription` for the description, and `unstable_AddMediaLibraryItemBadge` for the function in `apis`.
- The `unstable_` prefix means the API can change in a minor release. The registration has no runtime checks: only the types constrain `pluginId` and `useBadge`.

## Releases list

The Releases list page (`@strapi/content-releases`) has two hooks of the same kind as the Media Library ones. The plugin creates them in its `register` on every edition, so `registerHook` never throws, even where the page itself is not available. Register handlers from the plugin's `bootstrap`. Their names are in `HOOKS` in [`packages/core/content-releases/admin/src/constants.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/content-releases/admin/src/constants.ts). The page and the Media Library run them with the same internal helpers, [`usePluginListExtensions`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/hooks/usePluginListExtensions.ts), so the checks and the console warnings are the same. The types are exported from `@strapi/content-releases/strapi-admin`: `unstable_InjectReleasesColumnsArgs`, `unstable_InjectReleasesFiltersArgs` and `unstable_ReleasesTableHeader`.

`ContentReleases/pages/Releases/unstable_inject-in-filters` gets `{ displayedFilters }`, empty without a plugin, and takes toolbar filters only, as in the Media Library. The same `Component` works on the three pages.

- The filter sits on the right of the filter bar, before Sort. The core filters stay in the Filters popover.
- The page sends the value under `plugins[<pluginId>][<name>]` with `GET /content-releases`, which drops `plugins` before it validates and queries. The route belongs to `plugin::content-releases`: a plugin finds it in `strapi.plugin('content-releases').routes.release.routes` by handler (`release.findPage`), adds its middleware, and applies the value with a query scope on `plugin::content-releases.release`.
- A toolbar filter counts as a filter: "Clear all" shows, the empty state says that no release matches the filters, and both clear the toolbar filters with the core ones.
- The value stays in the URL across sort, pagination and the core filters.
- The header's release count follows the filters. The core filters leave the pending releases count and the status counts alone, but a query scope also narrows them: the route counts with `strapi.db.query` and the query builder. The license limit reads the pending releases count, so a scope owner that narrows it must keep that limit counting every pending release.

`ContentReleases/pages/Releases/unstable_inject-column-in-table` gets `{ displayedHeaders }` and returns it. A header has a `name`, a `label` (a string or a message descriptor with an `id`) and a `cellFormatter`, which gets the release as the list returns it.

- The core headers, in order: `name`, `status`, `schedule`, `entries`, `releaseCondition`. Name stays first: other headers render after it, in the returned order.
- Plugin columns are never sortable: the Sort menu lists the server's fields only.
- A header named like a core column renders the core cell. A header without a `name` or a `label`, or with a name already shown, is skipped, and a `cellFormatter` that is not a function leaves the cell empty. When the last handler returns nothing, the core columns stay.

## Release details

The entries table of a release has one hook, `ContentReleases/pages/ReleaseDetails/unstable_inject-column-in-table`. It works like the Releases list column hook, with the same checks and warnings. `@strapi/content-releases` creates it in its `register`. Its type is exported from `@strapi/content-releases/strapi-admin`: `unstable_InjectReleaseDetailsColumnsArgs`.

- The core headers, in order: `name`, `locale` (only with the i18n plugin), `content-type`, `action`, `status`. Name stays first. A plugin must not name a header `locale`, even without the i18n plugin. The core cell for `locale` always shows, so the plugin cell is lost.
- The row actions at the end of each row have no header. Plugins cannot move them.
- `cellFormatter` gets the release action as `GET /content-releases/:id/actions` returns it. In a release that ran, its `entry` is `null` when the entry was deleted after the run. A plugin that adds its own field to the actions reads it there.

```tsx
app.registerHook(
  'ContentReleases/pages/ReleaseDetails/unstable_inject-column-in-table',
  ({ displayedHeaders }: unstable_InjectReleaseDetailsColumnsArgs) => ({
    displayedHeaders: [
      ...displayedHeaders,
      {
        name: 'my-plugin.fruit',
        label: { id: 'my-plugin.fruit', defaultMessage: 'Fruit' },
        cellFormatter: (action) => <FruitCell action={action} />,
      },
    ],
  })
);
```

## Related

- [Filters](./filters.md): the core filter bar, stored under `filters` in the URL.
- [`@strapi/admin`](./index.md): `StrapiApp`, `registerHook` and the other registration APIs.
