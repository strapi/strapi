---
name: test-suites
description: Use when writing, fixing or reviewing a test in `tests-next/` (`*.api-test.ts`, `*.ui-test.ts`, `*.cli-test.ts`, `tests-next/shared/`). Not for unit or frontend tests in `__tests__/`.
---

# Test suites (`tests-next/`)

## Read before you set up an app or run a suite

- [tests-next/README.md](../../../tests-next/README.md): apps, ports, databases, resets, edition.
- api: [tests-next/api/README.md](../../../tests-next/api/README.md), with the test file shape and the helpers.
- ui: [tests-next/ui/README.md](../../../tests-next/ui/README.md), with "Writing a test", roles, seeding and Page Objects.
- cli: its README if `tests-next/cli/README.md` exists. Otherwise `tests-next/cli/tests/helpers.ts` and the tests in `tests-next/cli/tests/strapi/`.

A **new** test file in `tests-next/`: while `tests/` exists, first check that its domain is migrated in that suite, with the `test-suites-migration` skill.

## Rules the READMEs don't state

- Run `yarn build` first, and again after a change under `packages/`.
- Set up data with the scaffolders and seeders only: no old `.tar` / export datasets, no transfer to import data, no `createTestBuilder`.
- Drive Strapi from outside: HTTP, or the CLI as a child process. No `global.strapi` and no in-process Strapi in a test.
- A test that needs only a future flag gets no `@ee` tag.
- A ui spec that needs a future flag runs on an app variant that sets it (`test.use({ appVariant })`, variants in `tests-next/ui/setup/app-variants.ts`, e.g. `admin-mfa`); see `tests-next/ui/README.md`.
- Never raise a timeout to fix a failure. Read the error, the server logs (`server.logs()`) or the Playwright trace.
- When a test needs a hook into Strapi, add a test plugin route (`/api/tests/*`, loopback only, in `tests-next/shared/test-plugin/`), not a public endpoint or an `auth: false` route in the app.

## Run

```bash
# <pkg>: @strapi/tests-api, @strapi/tests-cli, @strapi/tests-e2e (ui)
yarn workspace <pkg> test <path>   # by title: -t "…" (Vitest), --grep "…" (Playwright)
yarn workspace <pkg> lint          # --max-warnings=0: an unused eslint-disable fails too
yarn workspace <pkg> test:ts
```

Two checkouts that run suites at the same time collide on ports (`Port … is already in use`): give each its own `TESTS_PORT_BASE`, for example `9800`.
