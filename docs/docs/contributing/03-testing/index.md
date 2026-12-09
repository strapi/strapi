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

The type checks of what an application sees of the published types live in `tests/types/`. They compile programs against the built packages, so run `yarn build` first. See the [tests README](https://github.com/strapi/strapi/blob/develop/tests/README.md#type-checks).

Each root `test:types:*` script runs a script of the `@strapi/tests-types` workspace (`tests/types/package.json`).

```bash
yarn test:types:registries                 # registered contracts, from consumer programs
yarn test:types:example                    # the strict types example application (examples/strict-types)
yarn test:types:contract-any               # no new any in the registered contracts
yarn test:types:strict-off --build-base    # strict types off: no type of the merge base narrows or changes
```

## API integration tests

The API integration tests live in `tests/api/tests/`, one folder per domain, and run with Vitest, one app per test file. Run `yarn build` first: the generated apps run the workspace packages from their `dist`. EE-only tests run only with `STRAPI_TEST_EDITION=ee` and a `STRAPI_LICENSE`. See the [api README](https://github.com/strapi/strapi/blob/develop/tests/api/README.md) for the test file shape, the helpers and how to debug a failing test.

```bash
yarn workspace @strapi/tests-api test                                   # SQLite, CE
TESTS_DATABASE=postgres yarn workspace @strapi/tests-api test
TESTS_DATABASE=mysql yarn workspace @strapi/tests-api test
STRAPI_TEST_EDITION=ee yarn workspace @strapi/tests-api test tests/core  # EE, needs STRAPI_LICENSE
```

The legacy API, E2E and CLI suites are deleted, and `tests-next/` was renamed `tests/`. CI fails a pull request that still adds a legacy test (`*.test.api.(js|ts)` under `tests/api/`, a spec under `tests/e2e/`, `*.test.cli.(js|ts)` under `tests/cli/`), and any pull request that has a file under `tests-next/`, even one it doesn't add ([`check-legacy-test-paths.mjs`](https://github.com/strapi/strapi/blob/develop/scripts/check-legacy-test-paths.mjs)).

## CLI tests

The CLI tests live in `tests/cli/tests/`. They use Vitest and run the CLI in a child process. Each test file generates its own empty app, adds content types with the scaffolders and data with the seeders of `@strapi/tests-shared`. See the [cli README](https://github.com/strapi/strapi/blob/develop/tests/cli/README.md) for the test file shape, the helpers and how to debug a failing test.

Run `yarn build` first: the generated apps run the workspace packages from their `dist`.

```bash
yarn nx run @strapi/tests-cli:test                            # SQLite
TESTS_DATABASE=postgres yarn nx run @strapi/tests-cli:test
TESTS_DATABASE=mysql yarn nx run @strapi/tests-cli:test
```

## E2E tests

The E2E tests use Playwright. They are the ui suite: the specs live in `tests/ui/tests/`, in one folder per domain, such as `admin`, `content-manager` and `i18n`, and end in `.ui-test.ts`. Run `yarn build` first.

```bash
yarn playwright install chromium webkit                                   # once per Playwright version
yarn nx run @strapi/tests-e2e:test                                        # all tests, Chromium
yarn nx run @strapi/tests-e2e:test -- --project=chromium tests/app        # one folder
STRAPI_TEST_EDITION=ee STRAPI_LICENSE=… yarn nx run @strapi/tests-e2e:test  # EE: @ee and @smoke tests
```

Read the [ui suite README](https://github.com/strapi/strapi/blob/develop/tests/ui/README.md) before you write or change an E2E test. [Enterprise plugins](./e2e/03-enterprise-plugins.md) describes the job that runs the tests of the private Enterprise plugins.

## Before you open a pull request

Run at least:

```bash
yarn test:unit && yarn test:front && yarn test:ts && yarn lint && yarn prettier:check
```

CI also runs the E2E tests on every pull request that changes packages, tests or CI files. They are slow. Pass a folder or a file to run only some tests locally.
