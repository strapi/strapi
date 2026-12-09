---
title: Testing
description: The test types of the Strapi monorepo (unit, front-end, TypeScript, API integration, CLI and E2E) and the command that runs each one.
status: draft
review_notes:
  - Summarized from AGENTS.md; add per-suite conventions.
---

This page lists the test types of the monorepo and the command that runs each one. Run the commands at the repo root.

## Unit tests

Unit test files live in `__tests__/` folders inside each package. Run them first, because they are the fastest.

```bash
yarn test:unit
yarn test:unit:watch
yarn test:unit:update   # update snapshots
```

## Front-end tests

Front-end tests cover the admin panel. Their files also live in `__tests__/` folders inside each package.

```bash
yarn test:front              # run all front-end tests
yarn test:front:update       # update snapshots
```

## Type checking

```bash
yarn test:ts   # all packages, front-end and back-end
```

The type checks of what an application sees of the published types live in `tests-next/types/`. They compile programs against the built packages, so run `yarn build` first. See the [tests-next README](https://github.com/strapi/strapi/blob/develop/tests-next/README.md#type-checks).

```bash
yarn test:types:registries                 # registered contracts, from consumer programs
yarn test:types:contract-any               # no new any in the registered contracts
yarn test:types:strict-off --build-base    # strict types off: same types as the merge base
```

## API integration tests

The API integration tests live in `tests-next/api/tests/`, one folder per domain, and run with Vitest, one app per test file. Run `yarn build` first: the generated apps run the workspace packages from their `dist`. EE-only tests run only with `STRAPI_TEST_EDITION=ee` and a `STRAPI_LICENSE`. See the [api README](https://github.com/strapi/strapi/blob/develop/tests-next/api/README.md).

```bash
yarn workspace @strapi/tests-api test                                   # SQLite, CE
TESTS_DATABASE=postgres yarn workspace @strapi/tests-api test
TESTS_DATABASE=mysql yarn workspace @strapi/tests-api test
STRAPI_TEST_EDITION=ee yarn workspace @strapi/tests-api test tests/core  # EE, needs STRAPI_LICENSE
```

The legacy suite in `tests/api/` has no tests left. Its runner (`yarn test:api`) goes with the rest of `tests/` at the cutover.

## CLI tests

The CLI tests live in `tests-next/cli/`. They use Vitest and run the CLI in a child process. Each test file generates its own empty app, adds content types with the scaffolders and data with the seeders of `@strapi/tests-shared`. See the [tests-next README](https://github.com/strapi/strapi/blob/develop/tests-next/README.md).

Run `yarn build` first: the generated apps run the workspace packages from their `dist`.

```bash
yarn nx run @strapi/tests-cli:test                            # SQLite
TESTS_DATABASE=postgres yarn nx run @strapi/tests-cli:test
TESTS_DATABASE=mysql yarn nx run @strapi/tests-cli:test
```

## E2E tests

The E2E tests use Playwright. The specs live in `tests/e2e/tests/`, in one folder per domain, such as `admin`, `content-manager` and `i18n`.

```bash
yarn playwright install                          # one-time browser install
yarn test:e2e --setup --concurrency=1            # run all domains one after the other
yarn test:e2e --domains content-manager admin    # run some domains
yarn test:e2e --concurrency=3                    # run three domains in parallel
```

If you change the app template or hit setup problems, run `yarn test:e2e:clean` to remove the generated test apps before the next run.

Read these pages before you write or change an E2E test:

- [E2E setup](./e2e/00-setup.md): Playwright install, Enterprise Edition runs, runner options and environment variables.
- [E2E app template](./e2e/01-app-template.md): how the shared app template feeds the generated test apps.
- [E2E data transfer](./e2e/02-data-transfer.md): the data transfer workflows that the tests rely on.

## Before you open a pull request

Run at least:

```bash
yarn test:unit && yarn test:front && yarn test:ts && yarn lint && yarn prettier:check
```

CI also runs the E2E tests on every pull request. They are slow. Use `--domains` to run only some domains locally.
