---
title: '@strapi/email'
sidebar_label: 'email'
description: 'Core plugin that sends emails through a configurable provider and adds an admin settings page to check the setup.'
package: '@strapi/email'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
---

## Purpose

`@strapi/email` is a core plugin that sends emails from a Strapi application. It hides the email backend behind one `send` function and one config key, `provider`. It runs on the server, with a small admin part for the settings page.

The admin panel uses it to send password reset emails. The `users-permissions` plugin uses it for its confirmation and reset emails. Application developers call it from their own code. Provider packages such as `@strapi/provider-email-nodemailer` implement the actual delivery.

## Key concepts

### Provider

A provider is a module that exports `init(providerOptions, settings)` and returns an object with a `send` function. It can also return `verify`, `isIdle`, `close` and `getCapabilities`. The contract is `Providers.Email.Factory` and `Providers.Email.Provider` in `@strapi/types`. The official providers check their export against it with `satisfies Providers.Email.Factory<ProviderOptions>`, and export their `name`, e.g. `nodemailer`. An application writes its provider with `factories.createEmailProvider` from `@strapi/strapi`, which types the module and returns it unchanged. The plugin `require`s the module with no `.default` interop, so it must be the CommonJS export itself (`export =` or `module.exports =`). See [`providers/email.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/types/src/providers/email.ts). The `bootstrap` function reads `plugin::email` config, loads the module `@strapi/provider-email-<provider>` (or the plain module name when no such package exists), and stores the instance in `strapi.plugin('email').provider`. If the module fails to load, bootstrap throws `Could not load email provider`. See [`bootstrap.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/email/server/src/bootstrap.ts).

The default config uses the `sendmail` provider and a `defaultFrom` address. The package depends on `@strapi/provider-email-sendmail` for this default. See [`config.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/email/server/src/config.ts).

### Email service

The `email` service has four functions: `send`, `sendTemplatedEmail`, `getProvider` and `getProviderSettings`. `send` passes the options to the provider. `getProvider` returns the provider instance typed as `Providers.Email.Provider`. `sendTemplatedEmail` fills `subject`, `text` and `html` with a lodash template, and allows only the variables that exist in the data object. The template must have `subject` and `text`; `html` is optional. Other code calls it as `strapi.plugin('email').service('email')`. See [`services/email.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/email/server/src/services/email.ts).

### Routes

The plugin has two route sets. The `content-api` route `POST /` sends an email. Its request body and response schemas come from an `EmailRouteValidator` and feed the generated OpenAPI document; the body schema describes the documented fields (`from`, `to`, `cc`, `bcc`, `replyTo`, `subject`, `text`, `html`) and accepts any other key as a provider option. Only `to` is required. `from` takes an address string or an address object (`{ name, address }` for nodemailer, `{ name, email }` for SendGrid; other keys are kept). `to`, `cc`, `bcc` and `replyTo` take an address or a list of them; `subject` and `text` are optional so html-only and template sends match. The `send` controller does not validate against that schema: it answers `400 ValidationError` only when the body is not a JSON object (an array; the JSON body parser already answers 400 for a top-level primitive or `null`) and passes every field to the provider unchanged. A malformed field gets whatever the provider answers. The admin `POST /` route shares this controller. The `admin` routes are `send`, `test`, `settings` and `verify`. The settings page calls only `test`, `settings` and `verify`; `send` is not used by the admin UI. All four require the `plugin::email.settings.read` permission, which `bootstrap` registers in the admin action provider.

### Rate limit middleware

The plugin defines the middleware `plugin::email.rateLimit`, built on `koa2-ratelimit`. It keys the limit on `request.body.email`. The admin authentication routes use it. The email routes of the plugin do not. Read `plugin::email` config `ratelimit` to change the limits. See [`middlewares/rateLimit.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/email/server/src/middlewares/rateLimit.ts).

### Settings page

The admin part adds an `Email Plugin` section to the admin settings with `app.addSettingsLink`. The page shows the config from the `settings` route and offers a test email. It also offers a connection check when the provider has a `verify` function. The `capabilities` and `isIdle` fields come from optional provider functions. The response types are in [`shared/types.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/email/shared/types.ts). They reuse `Providers.Email.Capabilities` and `Providers.Email.Settings` from `@strapi/types`.

## Related

- [Extension points](../../../architecture/04-extension-points.md): how plugins register config, routes, services and middlewares.
- [Server lifecycle](../../../architecture/02-server-lifecycle.md): when the plugin `bootstrap` runs and loads the provider.
- [Authentication](../../../architecture/08-authentication.md): password reset flows send email through this plugin.
- [`@strapi/provider-email-sendmail`](../../providers/email-sendmail/index.md): default provider.
- [`@strapi/provider-email-nodemailer`](../../providers/email-nodemailer/index.md): SMTP provider that supports `verify`.
- [`@strapi/plugin-users-permissions`](../../plugins/users-permissions/index.md): sends confirmation and reset emails.
