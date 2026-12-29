# Libre Strapi

Fork of Strapi 5.68.0. This file records what differs from upstream and the numbers later work is
compared with.

## No Enterprise code

These upstream directories carry the Strapi Enterprise license and are removed. Do not copy code
from them, and do not merge them back from upstream:

- `packages/core/admin/ee`, `packages/core/core/src/ee`
- `packages/core/content-releases`, `packages/core/review-workflows`
- `packages/core/content-manager/{admin,server}/src/{history,preview}`

SSO, Audit Logs, Review Workflows, Releases and Content History are to be written from public
documentation, by someone who has not read those directories.

`strapi.ee` and `@strapi/admin/strapi-admin/ee` still exist because plugins read them. They always
answer as an app without a license.

The schema sync keeps the tables of the removed features (`UNSHIPPED_FEATURE_TABLES` in
`packages/core/database/src/schema/diff.ts`), so an existing database loses no data.

## Tooling

- Bun replaces Yarn, ESLint, OxLint, Prettier and lint-staged: `bun install`, `bun lint`, `bun fmt`
  and `bun check`, all configured in `bunfig.toml`. `tsc` only writes the `.d.ts` files, which
  `bun check` cannot do. Nx still orders and caches the builds, and Jest and Vitest run the tests.
- Vite is the only admin bundler. An app with `src/admin/webpack.config.*` gets a warning, and
  `--bundler webpack` is an error.

## Baseline, 2026-12-29

Apple M4, Bun 1.5.0, Node 24.21.0, Postgres 16 in Docker, 300 published articles of about 5 KB,
50 connections. The load generator ran on the same machine. Average requests per second:

| Endpoint                  | Upstream, Node | Upstream, Bun | This fork, Bun |
| ------------------------- | -------------: | ------------: | -------------: |
| `/_health`                |         14,400 |        24,100 |         23,000 |
| 25 articles               |            697 |         1,014 |          1,040 |
| 25 articles, `populate=*` |            400 |           549 |            535 |
| Memory after load (MB)    |            830 |           543 |            536 |

The Bun list rows are the mean of three interleaved 4-second runs; the others of two runs in
sequence. The Node server ran without a heap limit, Bun with `--smol`.

## Use it in an existing Strapi app

The packages keep the `@strapi/*` names inside the app through npm aliases, so imports, plugins and
scripts stay the same. They are not on npm yet: build the tarballs with `bun run build` and
`node scripts/libre/pack.mjs <out-dir>`, then publish them to a registry of yours.

Change only `package.json`:

```json
{
  "dependencies": {
    "@strapi/strapi": "npm:@yan-ad/libre-strapi@5.68.0",
    "@strapi/plugin-users-permissions": "npm:@yan-ad/libre-plugin-users-permissions@5.68.0"
  },
  "overrides": {
    "@strapi/admin": "npm:@yan-ad/libre-admin@5.68.0",
    "@strapi/utils": "npm:@yan-ad/libre-utils@5.68.0"
  }
}
```

Alias every other `@strapi/*` package of this repo that the app lists too. `@strapi/design-system` and
`@strapi/icons` still come from Strapi. This was checked with Bun 1.5.

A plugin can add a login method below the password form: register a component named `passkeys.login`
with `app.addComponents`. It gets `onAuthenticated(token)`, which starts the session.
