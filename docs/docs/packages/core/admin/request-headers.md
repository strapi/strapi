---
title: Request headers
description: 'How a plugin adds headers to the requests the admin sends to the Strapi server, what happens when a provider fails, and how to clear the cached data when the context changes.'
tags:
  - frontend
  - public-api
---

A plugin can add headers to the requests that the admin sends to the Strapi server, for example the space that a browser tab works in. The plugin registers a provider: a function that returns the headers. The API is unstable, so it can change in a minor release. Code: [`admin/src/utils/getFetchClient.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/utils/getFetchClient.ts).

```ts
register(app) {
  const removeHeaders = app.unstable_addRequestHeaders(() => ({
    'x-strapi-space': getSelectedSpace(),
  }));
}
```

`app.unstable_addRequestHeaders` returns a function that removes the provider. The same function is exported from `@strapi/admin/strapi-admin`, next to `unstable_getRequestHeaders`.

## Which requests get the headers

- Every request of the fetch client: `get`, `post`, `put` and `del` of `getFetchClient` and `useFetchClient`. The RTK Query `adminApi` uses the fetch client in its base query, so its endpoints get the headers too.
- Media Library uploads: `uploadFileViaXHR` and the upload from URLs in the upload package. They do not use the fetch client, so they call `unstable_getRequestHeaders()` themselves.

Requests that do not get the headers:

- Requests of the fetch client to `/admin/login`, `/admin/logout`, `/admin/access-token`, `/admin/init`, `/admin/registration-info`, `/admin/register`, `/admin/register-admin`, `/admin/forgot-password`, `/admin/reset-password` and `/admin/providers`. These requests have no context such as a space, so the fetch client does not read the providers for them, and a provider that fails cannot block a login or a logout. The match is on the exact path that the caller gives: `/admin/login-history` or `/admin/providers/options` still get the headers.
- The token refresh call to `/admin/access-token` in `postAccessToken`, which does not use the fetch client.
- The call to `/content-manager/preview/script` in [`Preview.tsx`](https://github.com/strapi/strapi/blob/develop/packages/core/content-manager/admin/src/preview/pages/Preview.tsx). It uses a plain `fetch`.
- The call to `/admin/project-type` in [`browserStrapi.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/utils/browserStrapi.ts). It runs before the plugins register.
- Asset downloads and media URLs in the upload package. [`downloadFile.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/upload/admin/src/utils/downloadFile.ts) and its legacy copy use a plain `fetch`.
- A plugin's own `fetch` or `XMLHttpRequest`. Code that does not use the fetch client must call `unstable_getRequestHeaders()` and add the result to its request.

## How the headers are merged

The fetch client builds the headers with `Headers.set()`. Header names are case-insensitive, so a later source replaces an earlier one whatever its casing:

1. The defaults: `Authorization`, plus `Accept` and `Content-Type` except for a `get` with a `responseType` other than `json`.
2. The provider headers, in the order the providers were registered.
3. The `headers` option of the call.

A provider cannot replace `Authorization`, `Content-Type` or `Accept`: these headers are left out of its result. A `headers` option of the call replaces a provider header with the same name. The admin's step-up token uses this option: with two-factor authentication on, the sensitive requests send `X-Strapi-Reauth` as a `headers` option of the call (for example `stepUpConfig` in `admin/src/services/mfa.ts`), so a provider cannot replace it.

A value that is `undefined` or `null` only skips the entry of that provider. If an earlier provider returned a value for the same name, the request still sends that value. If no provider returns a value, the request goes out without the header. Thus the server must reject a request that needs the header and does not have it. For a `FormData` body, `post` and `put` remove `Content-Type`, so the browser sets the multipart boundary.

## When the providers are read

A call reads the providers once, when it starts. The retry after a 401 sends the same values as the first attempt. Without this, a write sent while the tab worked in one space could be replayed in another space if the tab switched while the token refreshed. `uploadFileViaXHR` also reads the providers once and reuses them for its retry.

A new Media Library drop reads the providers once, when the user drops the files. All files of the drop and all retries of these files send the same values, also when the tab switches space while the drop uploads. If the read fails, every file of the drop shows an upload error and no file is sent. A retry then reads the providers again, once for the whole drop, and all later retries of the drop send these values. In a media field, when the failed row is no longer in the upload store, Retry starts a new drop with the same file, so it reads the providers again. `uploadFileViaXHR` reads the providers itself only when its caller does not give it the headers. The legacy Media Library (`useLegacyMediaLibrary`) does not give them, so it reads the providers once per file.

## When the context changes

When the tab switches to another context, for example another space, the data that the admin cached for the old one must go, without a page reload. Call the function that `unstable_useClearAdminCache()` returns, from `@strapi/admin/strapi-admin`, right after the provider starts returning the new value. Ask the user first when a form has unsaved edits: see [Before the switch](#before-the-switch). Code: [`admin/src/hooks/useClearAdminCache.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/hooks/useClearAdminCache.ts) and `clearAdminApiCache` in [`admin/src/services/admin.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/services/admin.ts).

```tsx
const clearAdminCache = unstable_useClearAdminCache();

const onSpaceChange = (space: string) => {
  sessionStorage.setItem('my-plugin:space', space);
  clearAdminCache();
};
```

The function:

- Resets the RTK Query `adminApi` cache, as `adminApi.util.resetApiState()` does, so every query starts again and an answer to a request sent before the call is dropped.
- Keeps the last value of `init`, `information`, the current user and their permissions while they refetch, so the admin layout does not show its loading screen. `adminApi.util.resetApiState()` alone drops them, and the layout unmounts the page until they come back. A page with its own queries still shows its loading state and mounts again, so its unsaved edits are lost: see [Before the switch](#before-the-switch).
- Resets the react-query cache, which the legacy Media Library, the Users & Permissions plugin and the Email plugin use: its queries on screen refetch and the others lose their data. A query with `initialData` goes back to it, and one with `enabled: false` stays there until it runs again.

Limits:

- The user stays the same. Until the new permissions come back, the admin checks the previous ones; the server still checks each request. When the user changes, the admin resets everything itself and shows its loading screen.
- If one of the kept queries fails to refetch (for example a 403 in the new context), it keeps its previous value and gets the error: the plugin handles that case.
- The reset also drops the state of mutations in flight, so a Save button can turn active again before its request ends. Call the function when no save is pending.
- The Content Manager shows its own loading screen until it has the content types of the new context, and then mounts its page again. Its side menu never shows the old links (`adminApi.util.resetApiState()` also resets them).
- The Content Manager waits for the new permissions before it checks the new content types against them (`isFetchingPermissions` of `useAuth`). Otherwise the previous permissions could hide every new content type, and it would send the user to its 403 page, which does not send them back.
- The Content Manager list view keeps its filters, sort and page size per model in `localStorage` (keys that start with `STRAPI_LIST_VIEW_SETTINGS:<model>`), and the function does not clear them. A relation filter chosen in the previous context can point to entries that do not exist in the new one.
- Data that a plugin keeps outside these two caches, in its own state or store, is the plugin's to clear.
- Calling it again before the previous call has restored its values (two listeners, or a fast switch through several contexts) is safe: the values kept by the first call are restored, and each query refetches once.

### Before the switch

The Content Manager edit view mounts again after the reset, and so do the pages that load their own data, such as the Settings edit pages. The URL does not change, so no navigation prompt runs and unsaved edits are lost. Ask the user before the provider starts returning the new value: `unstable_hasUnsavedChanges()`, from `@strapi/admin/strapi-admin`, returns `true` while a form that renders the admin's `Blocker` has unsaved edits. Session-expiry logout uses the same check before it signs the user out.

```tsx
const clearAdminCache = unstable_useClearAdminCache();
const [pendingSpace, setPendingSpace] = React.useState<string | null>(null);

const switchSpace = (space: string) => {
  sessionStorage.setItem('my-plugin:space', space);
  clearAdminCache();
};

const onSpaceChange = (space: string) => {
  if (unstable_hasUnsavedChanges()) {
    // Opens a ConfirmDialog whose confirm button calls switchSpace(pendingSpace)
    setPendingSpace(space);
    return;
  }

  switchSpace(space);
};
```

The forms that render `Blocker` are the Content Manager edit view and preview, and the Media Library asset details. The Settings edit pages do not render it: they have no prompt when the user navigates away either, so their edits are lost without a warning. A plugin form registers its own edits with the `Blocker` of the admin's `Form`.

### A new tab keeps the tab's context

A plugin can keep the context of a tab in `sessionStorage`, which each tab has its own copy of. The browser copies it only to a tab opened with an opener. The Content Manager opens these admin links in a new tab with an opener: "Open in new tab" in the list view, a relation opened in a new tab, and Edit in the bulk publish dialog. They open the tab with `window.open` and then set its `opener` to `null`: the copy is made when the tab opens, so the new tab keeps it but has no handle on the tab that opened it (`openInNewTab` in the Content Manager's `utils/newTab.ts`). The relation link and the bulk publish Edit link do it on a plain click. With a Ctrl, Cmd or Shift click, a middle click, or from the address bar, the browser opens the tab itself and it starts without a copy. "Open in new tab" in the list view is a menu item that always copies it. So the plugin needs a fallback, for example the last context chosen in any tab.

## When a provider fails

If a provider throws, returns a value that is not a plain object (for example a promise from an `async` function, an array or `null`), or returns an invalid header name or value (for example a value that is not a string), the request fails with a `RequestHeadersError` and is not sent. For an invalid header, the message names the header. For a provider that throws, the thrown error is the `cause`. Header values must be Latin-1 without line breaks, so send identifiers rather than display names. A forbidden name such as `Cookie`, `Origin`, `Sec-*` or `Proxy-*` does not fail: the browser drops it without an error.

When a provider has no context yet, for example before the user selects a space, it returns `undefined` for the header. It throws only on a real failure. A provider that throws too early also blocks requests such as `/admin/users/me`, so the admin cannot see that a stale session ended.

The request fails instead of going out without the header, because the server could then run it in the wrong context, for example the default space. For endpoints that use the admin base query, RTK Query returns the error as a `SerializedError` named `RequestHeadersError`, so check `error.name` there. The upload mutations have their own `queryFn`: `uploadFiles` and `uploadFromUrls` mark the rows as failed, and `uploadFromUrls` and `uploadFileSilently` return an `UnknownError`. After a failed read, `uploadFiles` returns no error and no files: only the rows show the failure. `instanceof RequestHeadersError` works only for errors from `getFetchClient` or `unstable_getRequestHeaders`.

## CORS

When the admin is hosted on another origin than the server, the browser sends a preflight request before a request with a custom header. The `strapi::cors` middleware only allows `Content-Type`, `Authorization`, `Origin`, `Accept` and `X-Strapi-Reauth` by default ([`cors.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/middlewares/cors.ts)). Core does not add the provider headers to this list. The project adds the header names to the `headers` option of `strapi::cors`, or the browser blocks the requests.

The middleware merges the options with `{ ...defaults, ...config }`, so a `headers` option replaces the default list. It does not add to it. Keep the default headers in the list, `X-Strapi-Reauth` included: it carries the step-up token of the admin's sensitive requests (see [Step-up re-authentication](../../../architecture/12-admin-two-factor.md#step-up-re-authentication)), and without it those requests fail from another origin. The object entry replaces the `'strapi::cors'` string entry in `config/middlewares.js`. Keep one entry: Strapi mounts the entries in order, and `@koa/cors` ends an `OPTIONS` preflight, so the first cors entry answers the preflight and a second one never runs for it.

```js title="config/middlewares.js"
module.exports = [
  // ...
  {
    name: 'strapi::cors',
    config: {
      headers: [
        'Content-Type',
        'Authorization',
        'Origin',
        'Accept',
        'X-Strapi-Reauth',
        'x-strapi-space',
      ],
    },
  },
  // ...
];
```
