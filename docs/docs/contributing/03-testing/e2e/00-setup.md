---
title: Setup
description: 'Guide to setting up and running end-to-end tests with Playwright.'
tags:
  - testing
  - e2e
---

## Overview

This document explains at a high level how we create our app instance, run the e2e tests and what technology we're using for e2e tests. As well as a small section on writing tests.

## Get Started

To run the e2e tests, you must first install the playwright browsers.

```shell
npx playwright install chromium webkit
```

### Running Enterprise (EE) tests locally

To run the suite in **Enterprise** mode (or to let `yarn test:e2e` **auto-detect** EE when possible), put your license in the **e2e-specific env file**:

1. Copy `tests/e2e/.env.example` to **`tests/e2e/.env`** (path relative to the **monorepo root**). Do **not** put e2e-only variables in a `.env` at the monorepo root; the runner will not load it.
2. Set **`STRAPI_LICENSE`** to your license string (same role as the GitHub Actions secret `strapiLicense` on CI).

The unified runner (`tests/scripts/run-tests.js`) loads **`tests/e2e/.env`** with `dotenv` before starting Playwright; it does **not** automatically load `.env` from the repository root. Yarn/npm **`cross-env` does not read `.env` files** — only that loader does.

Then use:

| Goal                                                                    | Command            |
| ----------------------------------------------------------------------- | ------------------ |
| Auto (EE if `STRAPI_LICENSE` is set, else CE)                           | `yarn test:e2e`    |
| Always CE (license stripped from the runner process so Strapi stays CE) | `yarn test:e2e:ce` |
| Always EE runner mode (exits if `STRAPI_LICENSE` is missing)            | `yarn test:e2e:ee` |

Full precedence and CI behavior are documented in [CE vs EE and environment variables](#e2e-ce-ee-env) below.

### Default run

Because we require a "fresh" instance to assert our e2e tests against, that is included in the testing script. After `npx playwright install chromium webkit` (and optional EE `.env` above), run:

```shell
yarn test:e2e
```

This will spawn by default a Strapi instance per testing domain (e.g. content-manager) in `test-apps` where the an individual `playwright.config` will start the instance and run tests against. It will automatically link the dependencies from the instance to the monorepo because `test-apps` are not considered part of the monorepo but we want to be using the most recent version of strapi (published or development) therefore meaning our most recent code changes can be tested against.

If you need to clean the test-apps folder because they are not working as expected, run `yarn test:e2e:clean` (that target invokes `run-e2e-tests.js clean`).

### Running specific tests

To run only one domain, meaning a top-level directory in e2e/tests such as "admin" or "content-manager", use the `--domains` option.

```shell
yarn test:e2e --domains=admin
```

The `enterprise-plugins` domain needs the private Enterprise plugins, so it runs only when you name it with `--domains`. See [Enterprise plugins](./03-enterprise-plugins.md).

To pass file filters or Playwright-only flags (`--project`, `--grep`, `--reporter`, `--debug`, …), put them **after** a `--` that follows the runner options. (If you use **npm** instead of yarn, add one more `--` before those args: `npm run test:e2e -- --domains=admin -- login.spec.ts`.)

```shell
# run only login.spec.ts in the admin domain
yarn test:e2e --domains=admin -- login.spec.ts
```

You should still scope with `--domains` when filtering by file; otherwise every domain may be invoked and domains without that file can fail with "no tests found".

For **CI, scripts, or automation**, prefer `--reporter=line` after the inner `--` so the run exits without waiting on the HTML reporter.

### Running specific browsers

Locally, `yarn test:e2e` runs Chromium only. To run another browser, pass `--project` to Playwright with the value(s) `chromium` or `webkit`; pass it twice to run both. CI always passes `--project`, so every CI job keeps its browser.

```shell
yarn test:e2e --domains=admin -- login.spec.ts --project=webkit
yarn test:e2e --domains=admin -- --project=chromium --project=webkit
```

To debug your tests with a browser instance and the playwright debugger, you can pass the
`--debug` option like this:

```shell
yarn test:e2e --domains admin -- --debug
yarn test:e2e --domains admin -- login.spec.ts --debug
```

### Concurrency / parallelization

The runner uses `min(number of selected domains, concurrency)` **test apps** (`test-apps/e2e/test-app-*`), each bound to port `E2E_PORT_BASE + index`. `E2E_PORT_BASE` defaults to `8000`; set another base (for example `E2E_PORT_BASE=8300`) to run two e2e runs on one machine, such as from two worktrees. **`concurrency` defaults** to the number of domain folders under `tests/e2e/tests/` (not the count after `--domains`). The test apps run **in parallel**: each one takes the next domain as soon as it is free, heaviest domains first. A failing domain doesn't stop the others; the run fails at the end. CI runs two test apps per job (`--concurrency=2` in `.github/actions/run-e2e-tests/script.sh`). Spec files **inside** a domain are **serial** (`workers: 1`, `fullyParallel: false` in `playwright.base.config.js`).

The runner skips a domain whose specs are all gated off for the run, so it doesn't start Strapi just to skip every test: `media-library` unless `E2E_MEDIA_LIBRARY=legacy` is set (only the dedicated legacy Media Library job sets it), and `content-releases` and `review-workflows` in the Community Edition. The list lives in `tests/utils/runners/e2e-domains.js`, and `tests/utils/__tests__/e2e-domains.test.ts` fails if a spec in those domains isn't gated the same way.

```shell
# run at most one domain at a time (simplest logs; fully serial domains)
yarn test:e2e -c 1

# example: at most three domains at once
yarn test:e2e -c 3
```

### Sharding by duration

CI passes `--shard=i/n` after the inner `--`. When `tests/e2e/shard-weights.json` has weights for the edition and browser, the runner splits the spec files itself instead of letting Playwright split each domain by file count: `tests/utils/runners/shard-plan.js` packs every `(domain, spec file)` pair, weighted by its measured seconds, into `n × test apps` lanes, heaviest first. Each domain a lane runs also costs about 20 seconds to start and stop Strapi, so short files join a lane that already runs their domain. Every shard computes the same plan, so each file runs exactly once. A spec with no weight yet counts as a typical (median) file. Without weights, the runner falls back to Playwright's own `--shard`.

The weights go stale as specs are added, split or sped up. The e2e jobs upload their JUnit reports as `<edition>-e2e-junit-<browser>-<job index>` artifacts (kept 7 days). To regenerate the file, download them from a few recent develop runs with no flaky retries and average them:

```shell
gh run download <run-id> --repo strapi/strapi --pattern '*-e2e-junit-*' --dir /tmp/junit-<run-id>
node tests/scripts/e2e-shard-weights.js /tmp/junit-<run-id> /tmp/junit-<other-run-id>
```

### Env Variables to Control Test Config

Some helpers have been added to allow you to modify the playwright configuration on your own system without touching the playwright config file used by the test runner.

| env var                          | Description                                                                                                                                                                                                                    | Default                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| PLAYWRIGHT_WEBSERVER_TIMEOUT     | Timeout (ms) for starting the Strapi server                                                                                                                                                                                    | 160000 (160s)                                                  |
| PLAYWRIGHT_ACTION_TIMEOUT        | Playwright action timeout (e.g. `click()`)                                                                                                                                                                                     | 10000 (10s)                                                    |
| PLAYWRIGHT_EXPECT_TIMEOUT        | `expect()` assertion timeout                                                                                                                                                                                                   | 10000 (10s)                                                    |
| PLAYWRIGHT_TIMEOUT               | Per-test timeout                                                                                                                                                                                                               | 90000 (90s)                                                    |
| PLAYWRIGHT_OUTPUT_DIR            | Base for traces/screenshots/videos; each domain uses a subfolder `<domain>-<port>` under that base. Also used as the JUnit output directory when set; when unset, JUnit defaults to `test-apps/junit-reports`.                 | `../test-results` (relative to each generated test app config) |
| PLAYWRIGHT_VIDEO                 | Set `true` to save videos on failed tests                                                                                                                                                                                      | false                                                          |
| PLAYWRIGHT_REUSE_EXISTING_SERVER | If `true` (local only; **ignored when `CI` is set**), Playwright may skip starting Strapi when the test URL already responds — faster if you keep a matching server up, **risky** if edition or license differs from this run. | `false`                                                        |

## Strapi Templates

The test-app you create uses a [template](https://docs.strapi.io/developer-docs/latest/setup-deployment-guides/installation/templates.html) under `tests/app-template`. There we store premade content schemas and customisations such as other plugins, custom fields, or endpoints.

If you add anything to the template, be sure to add this information to [the docs](./01-app-template.md).

## Running tests with environment variables (needed to run EE tests) {#e2e-ce-ee-env}

Create **`tests/e2e/.env`** next to the e2e tests (see **`tests/e2e/.env.example`**). **`tests/scripts/run-tests.js`** loads that file with `dotenv` when it exists, then **`tests/utils/e2e-edition.ts`** applies CE vs EE so the runner, Playwright, and Strapi agree. Do not rely on the **repository root** `.env` for e2e — it is not loaded unless you change the runner.

Optional: **`STRAPI_DISABLE_LICENSE_PING=true`** in the same file can match CI EE jobs when your license is offline-only (see `.github/actions/run-e2e-tests/script.sh`).

### `STRAPI_E2E_EDITION` (recommended mental model)

| Value | Meaning                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ce`  | Community Edition: `STRAPI_DISABLE_EE=true` for Strapi; `STRAPI_LICENSE` is stripped from the runner env so children cannot boot as EE; EE-only specs are skipped. |
| `ee`  | Enterprise: `STRAPI_DISABLE_EE` cleared; `STRAPI_LICENSE` must be present (and valid for Strapi to boot as EE).                                                    |

**Resolution order** (see `tests/utils/e2e-edition.ts`):

1. **`yarn test:e2e:ce`** → always CE (license removed from env for this process).
2. **`yarn test:e2e:ee`** → EE; **exits with an error** if `STRAPI_LICENSE` is missing.
3. **`STRAPI_E2E_EDITION`** set to **`ce`** or **`ee`** (after `tests/e2e/.env` is loaded, plus CI `script.sh` or your shell) — use that edition (`ee` without a license falls back to CE with a warning unless you used `test:e2e:ee`, which fails instead).
4. Else **auto**: EE if `STRAPI_LICENSE` is non-empty, else CE.

**CI:** `.github/workflows/tests.yml` defines three e2e jobs, 21 with the matrix:

- **`e2e_ce`**: no `STRAPI_LICENSE` secret. The composite action runs with `runEE: false`, so `script.sh` sets `STRAPI_E2E_EDITION=ce`. Matrix: 4 Chromium shards and 6 WebKit shards.
- **`e2e_ee`**: `env STRAPI_LICENSE: ${{ secrets.strapiLicense }}` and `runEE: true`, so `script.sh` sets `STRAPI_E2E_EDITION=ee` and `STRAPI_DISABLE_LICENSE_PING=true`. Same matrix as `e2e_ce`.
- **`e2e_media_library_legacy`**: CE, Chromium only, `media-library` domain only. It runs the legacy Media Library specs (`mediaLibrarySuite: legacy`, `useLegacyMediaLibrary: true`). The tests-next ui suite tests the current Media Library.

CI runs **`script.sh`**, which exports **`STRAPI_E2E_EDITION`** (`ce` vs `ee`) before `yarn test:e2e`. **`e2e-edition.ts`** reads that (and **`STRAPI_LICENSE`**, **`STRAPI_DISABLE_LICENSE_PING`**, etc.) so the runner matches the job. Locally, the same applies: if you **`export STRAPI_E2E_EDITION=ce`** (or `ee`), that explicit value is respected when you run `yarn test:e2e`. If you want **pure auto** (license only: EE when `STRAPI_LICENSE` is set, else CE), **`unset STRAPI_E2E_EDITION`** so it is not set in your shell.

**Local — Yarn scripts** (`package.json`):

| Script             | Behavior                                                                                                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `yarn test:e2e`    | Uses **`STRAPI_E2E_EDITION`** from the environment when set (`ce` / `ee`, per the table above); otherwise **auto**: EE if `STRAPI_LICENSE` is set in `tests/e2e/.env` (or exported), otherwise CE. |
| `yarn test:e2e:ce` | Always **CE**; license is stripped from env so Strapi cannot start as EE.                                                                                                                          |
| `yarn test:e2e:ee` | **Fails fast** without `STRAPI_LICENSE`; otherwise EE in the runner (Strapi still needs a valid license to boot as Enterprise).                                                                    |

For convenience you can still use **`yarn test:e2e:ce`** / **`yarn test:e2e:ee`** instead of setting **`STRAPI_E2E_EDITION`** yourself.

Playwright’s `reuseExistingServer` is **off by default** (see **`PLAYWRIGHT_REUSE_EXISTING_SERVER`** in the **Env Variables to Control Test Config** table) so a process already listening on the test port is not mistaken for this run’s Strapi — edition and env match what `e2e-edition.ts` applied.

## Running tests with future flags

To test an unstable future feature, enable its flag in `tests/app-template/config/features.js`. The test app generator copies the whole template, `config/` included, into each generated app, so run the tests with `--setup` after you change it. See the documentation for [features.js](https://docs.strapi.io/dev-docs/configurations/features#enabling-a-future-flag).

## What is Playwright?

Playwright enables reliable end-to-end testing for modern web apps. It's cross browser, cross platform and cross language. At Strapi we use it for Javascript automated testing.

For more information check out their [docs](https://playwright.dev/docs/intro). If you're struggling with their APIs, then check out their specific [API documentation](https://playwright.dev/docs/api/class-playwright).

## What makes a good end to end test?

This is the million dollar question. E2E tests typically test complete user flows that touch numerous points of the application it's testing, we're not interested in what happens during a process, only the user perspective and end results. Consider writing them with your story hat on. E.g. "As a user I want to create a new entity, publish that entity, and then be able to retrieve its data from the content API".

Our E2E test suite should _at minimum_ cover the core business flows of the product and this is lead by the QA defined set for this. Consult with your QA if you're not sure.
