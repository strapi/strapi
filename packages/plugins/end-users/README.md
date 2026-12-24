# Strapi plugin End Users

Authentication for the end users of your application, built on [Better Auth](https://www.better-auth.com). End users are the people who use your front ends; they do not have access to the admin panel.

This plugin is in beta. It is an optional replacement for Users & Permissions, which stays available and unchanged.

## Features

- Sign-up and sign-in with an email or a username and a password, and with social and OpenID Connect providers
- Two-factor authentication with an authenticator app, an emailed code or backup codes
- Magic links, email codes and passkeys through Better Auth plugins
- Sessions that can be listed and revoked, by the user or by an administrator
- Roles and permissions for the Content API, with conditions such as "is owner"
- A profile content-type for your own user fields, edited in the Content-Type Builder
- A migration from Users & Permissions, with a compatibility mode for existing front ends

## Installation

```sh
# Using Yarn
yarn add @strapi/plugin-end-users

# Or using NPM
npm install @strapi/plugin-end-users
```

## GraphQL

A role can hide fields from a caller, and a hidden field is `null` in a GraphQL response. A required field is non-null in the schema, so a hidden one would turn into an error and null its parent. If your roles hide required fields, set `relaxRequiredOutput` in the GraphQL plugin's configuration, which makes required fields nullable in output types (input types are unchanged):

```js
// config/plugins.js
module.exports = {
  graphql: {
    config: {
      relaxRequiredOutput: true,
    },
  },
};
```

## Custom controllers and routes

The core controllers of a content type check an end user's permissions on every write. A controller you write or override does not get those checks by itself: if it calls the Document Service directly, it writes whatever its code says, whoever asks. Write through `strapi.contentAPI.permissions.write` instead, which does what the core controllers do:

```js
// src/api/note/controllers/note.js
const { createCoreController } = require('@strapi/strapi').factories;

module.exports = createCoreController('api::note.note', ({ strapi }) => ({
  async update(ctx) {
    const { auth } = ctx.state;

    // Validate and sanitize the request's query before it goes into `params`, `locale` or `status`
    await this.validateQuery(ctx);
    const query = await this.sanitizeQuery(ctx);

    const entry = await strapi.contentAPI.permissions.write(auth, 'api::note.note', {
      action: 'update',
      documentId: ctx.params.id,
      data: ctx.request.body.data,
      locale: query.locale,
      params: { fields: query.fields, populate: query.populate },
    });

    // `write` returns the entry as it was written: sanitize it for the caller
    const sanitizedEntry = await this.sanitizeOutput(entry, ctx);

    return this.transformResponse(sanitizedEntry);
  },
}));
```

`write` takes `action` (`create`, `update` or `delete`), the `documentId` of an update or delete (a single type finds its own document), `data`, `locale`, `status` and `params` (other Document Service params, which never override the others). For an end user it:

- refuses a create to a caller whose `create` permission gives no entry (403),
- writes a draft when the caller has no `publish` permission, and refuses with a 403 a request that asks for `status: 'published'` without it. Leave `status` out when the request names none,
- refuses an update or delete of an entry the caller's conditions do not match (404),
- validates and sanitizes `data` for the caller, so the owner stamp and the locked fields apply,
- writes in a transaction, and judges the data written against the caller's conditions. A refusal rolls the write back.

API tokens and Users & Permissions callers get the write as they always had it, with no extra query.

### What is checked before your handler runs

For an `update` or `delete` route of an `api::` content type (`handler: 'api::note.note.update'`, or the short `note.update` of a route under `src/api`), Strapi checks the stored entry for an end user before the handler runs, after the route's policies and middlewares. An entry the caller's conditions do not match is a 404.

The check is narrow:

- it covers content types of your own APIs (`api::`), not those of plugins,
- it covers only the entry named by `ctx.params.id`, in the `locale` of the query. A collection type's route needs an `:id` param, and `:id` must be the entry's `documentId`; if your route uses another key (a slug, a numeric id), set `entryCheck: false` on the route and check the entry in the handler. A single type's check is for its only document,
- it runs only when the caller's permission for the action has a condition. A permission with no condition has no entry to match, so nothing is asked.

A handler that writes a different id or locale than the one the route names is not covered by it: write through `write`, which checks the entry it writes.

That check is all the pre-handler step does. It does not cover:

- creates: the `create` permission, the owner stamp and the conditions of the data written are `write`'s,
- custom routes without an `id` param, or whose handler is not `<content type uid>.update` or `.delete`,
- the input rules: the owner stamp, the locked fields and the conditions of the data written. A handler that skips `write` skips them,
- the publish permission.

Strapi warns once per route in development when an end user's write on a conditioned permission completes without any entry check.

If your handler checks the entry itself (it calls `write`, or `strapi.contentAPI.permissions.assertEntry`), you can switch the check off for the route and avoid asking twice:

```js
// src/api/note/routes/note.js
const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::note.note', {
  config: {
    update: { entryCheck: false },
    delete: { entryCheck: false },
  },
});
```

A route that uses the core controller's own `update` or `delete` is not checked twice: those actions check the entry themselves.

## Documentation

- [End Users plugin](https://docs.strapi.io/cms/plugins/end-users)
- [Migrating from Users & Permissions](https://docs.strapi.io/cms/plugins/end-users/migrating-from-users-permissions)
