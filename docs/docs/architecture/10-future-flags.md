---
title: Future Flags
description: 'Feature flags that enable unstable features for testing and community feedback.'
---

In Strapi, we have incoming features that are not yet ready to be shipped to all users, but we aim to keep them updated with our codebase. Additionally, we want to offer community users the opportunity to provide early feedback on these new features or changes.

To achieve this, we use future flags, which enable unstable features **at your own risk**. These flags may change or be removed, and they may contain breaking changes.

A future flag gates a feature that has not shipped yet. Enabling one means the feature is likely to change or be removed, and parts of it may still be under development.

The flags Strapi declares are listed in `FeaturesFutureFlags` ([`features.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/types/src/core/config/features.ts)):

| Flag                             | Gates                                                                                                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `experimental_firstPublishedAt`  | The `firstPublishedAt` attribute on draft and publish content                                                                                                                                                     |
| `unstableCustomOrder`            | The [custom order](../packages/core/content-manager/07-custom-order.md) of collection type entries in the Content Manager                                                                                         |
| `unstableMediaLibraryAssetUsage` | The `isUsed` filter of the Media Library, and the `GET /upload/files/:id/references` and `POST /upload/files/usage-count` endpoints, all based on the [asset usage](../packages/core/upload/index.md#asset-usage) |
| `unstableAdminMfa`               | Admin two-factor authentication, trusted devices and passkeys                                                                                                                                                     |

The type also accepts any other string key, so a plugin can read its own flag without changing `@strapi/types`.

## How to enable a future flag

Add the flag under `future` in the `config/features.(js|ts)` file of your Strapi application. Create the file if it does not exist.

```ts
// config/features.ts

export default ({ env }) => ({
  future: {
    experimental_firstPublishedAt: env.bool('STRAPI_FEATURES_FUTURE_FIRST_PUBLISHED_AT', false),
  },
});
```

## How to add and read a future flag

Developers who introduce an unstable feature add its flag to `FeaturesFutureFlags`. The features config is part of the config object, so `strapi.config.get('features')` returns it.

To check a flag, use the API for your side of the code:

- **Server**: `strapi.features.future.isEnabled('flagName')`. The `features` service is created in [`services/features.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/features.ts). There is no `strapi.future` object.
- **Admin panel**: `window.strapi.future.isEnabled('flagName')`. The admin reads the features config that was passed in when the admin panel was built ([`browserStrapi.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/utils/browserStrapi.ts)).

Both return `true` only when the flag is set to `true`.

## Gate a server feature at registration time

A feature behind a future flag should leave an install with the flag off exactly as it was without
the feature: no routes, policies, middlewares, permission actions, lifecycles, models or boot work.
Gate where they are registered, not inside each handler:

- Read the flag in the feature's own `register` and `bootstrap` and return early when it is off.
  The Content Manager's custom order ([`custom-order/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/content-manager/server/src/custom-order/index.ts))
  and admin two-factor authentication ([`mfa/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/server/src/mfa/index.ts))
  follow this pattern. Content history ([`history/index.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/content-manager/server/src/history/index.ts))
  does the same on an EE feature.
- Routes: a router can be a callback that receives `{ strapi }` and is called when the routes are
  registered ([`register-routes.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/core/src/services/server/register-routes.ts)).
  Return no route when the flag is off. In the admin, add a separate router key: the `admin` router
  is deep-merged with the EE routes, and a callback there would break the merge.
- Models: store the feature's data in internal models added with `strapi.get('models').add` in
  `register`, as content history and two-factor authentication do
  ([`mfa/models/`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/server/src/mfa/models/index.ts)),
  rather than in content types or columns on existing ones. With the flag off the tables are not
  created and nothing can query them. A foreign key with `ON DELETE CASCADE` to the owning row
  keeps the data consistent while the feature's lifecycles are not subscribed.
- Services and controllers can stay registered: nothing reaches a controller without a route. A
  service method that an ungated path calls must check the flag before it touches the feature's
  models. Two-factor authentication routes every such query through a helper that throws an error
  naming the flag (`mfa/query.ts`), so a missed check fails clearly.

The routes are registered after the register phase and before the bootstrap phase, so a flag
must be on before register. The API suites (`tests/api`) set it in the app's config before
boot: `scaffoldConfig(app, 'features', { future: { <flag>: true } })`. A server script's
`register` hook runs after the core plugins registered, which is too late for their routes.

A test that needs the flag in different states over one database restarts its server with the
config changed in between (`server.restart({ beforeStart })`, then `scaffoldConfig`). Each boot is
its own process, so nothing a previous boot loaded, such as a plugin's router callbacks, carries
over: `tests/api/tests/core/admin/admin-mfa-flag-toggle.api-test.ts` does this.

The ui suites (`tests/ui`) get a flag through an app variant. `strapi build` bakes the flags
into the admin bundle, so a variant (`APP_VARIANTS` in
[`setup/app-variants.ts`](https://github.com/strapi/strapi/blob/develop/tests/ui/setup/app-variants.ts))
scaffolds the features config and gets an admin build of its own. A spec file opts in with
`test.use({ appVariant: 'admin-mfa', requires: { future: ['unstableAdminMfa'] } })`. See the
[ui README](https://github.com/strapi/strapi/blob/develop/tests/ui/README.md).

A CLI command is registered before the application configuration can be read, so it cannot be
left out when the flag is off. Check the flag right after the application loads and exit with an
error instead, as `admin:reset-user-mfa` does.

## Permanent flags are not future flags

A flag at the top level of `features` (for example `useLegacyMediaLibrary`) is supported configuration, not an unstable preview. Read it with `strapi.features.isEnabled('flagName')` on the server and `window.strapi.featureFlags.isEnabled('flagName')` in the admin panel.
