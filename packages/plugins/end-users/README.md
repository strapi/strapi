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

## Documentation

- [End Users plugin](https://docs.strapi.io/cms/plugins/end-users)
- [Migrating from Users & Permissions](https://docs.strapi.io/cms/plugins/end-users/migrating-from-users-permissions)
