---
name: test-suites
description: Use when writing, fixing or reviewing a test in `tests/` (`*.api-test.ts`, `*.ui-test.ts`, `*.cli-test.ts`, `tests/shared/`). Not for unit or frontend tests in `__tests__/`.
---

# Test suites (`tests/`)

## Read before you set up an app or run a suite

- [tests/README.md](../../../tests/README.md): apps, ports, databases, resets, edition.
- api: [tests/api/README.md](../../../tests/api/README.md), with the test file shape, the helpers and how to debug a failing test.
- ui: [tests/ui/README.md](../../../tests/ui/README.md), with "Writing a test", roles, seeding and Page Objects.
- cli: [tests/cli/README.md](../../../tests/cli/README.md), with the test file shape, the helpers and how to debug a failing test.

A test that an open PR still adds at a legacy path (the old API, E2E or CLI suites of `tests/`, or `tests-next/`) moves into its suite: see the `test-suites-migration` skill.

## Rules the READMEs don't state

- Run `yarn build` first, and again after a change under `packages/`.
- Set up data with the scaffolders and seeders only: no old `.tar` / export datasets, no transfer to import data, no `createTestBuilder`.
- Drive Strapi from outside: HTTP, or the CLI as a child process. No `global.strapi` and no in-process Strapi in a test.
- A test that needs only a future flag gets no `@ee` tag.
- A ui spec that needs a future flag runs on an app variant that sets it (`test.use({ appVariant })`, variants in `tests/ui/setup/app-variants.ts`, e.g. `admin-mfa`); see `tests/ui/README.md`.
- Never raise a timeout to fix a failure. Read the error, the server logs (`server.logs()`) or the Playwright trace.
- When a test needs a hook into Strapi, add a test plugin route (`/api/tests/*`, loopback only, in `tests/shared/test-plugin/`), not a public endpoint or an `auth: false` route in the app.

## Run

```bash
# <pkg>: @strapi/tests-api, @strapi/tests-cli, @strapi/tests-e2e (ui)
yarn workspace <pkg> test <path>   # by title: -t "…" (Vitest), --grep "…" (Playwright)
yarn workspace <pkg> lint          # --max-warnings=0: an unused eslint-disable fails too
yarn workspace <pkg> test:ts
```

Two checkouts that run suites at the same time collide on ports (`Port … is already in use`): give each its own `TESTS_PORT_BASE`, for example `9800`.
