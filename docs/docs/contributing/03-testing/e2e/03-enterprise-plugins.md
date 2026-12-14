---
title: Enterprise plugins
description: 'How the e2e job checks that Strapi changes do not break the private Enterprise plugins.'
tags:
  - testing
  - e2e
---

## Overview

The Enterprise plugins live in a private repository. They use Strapi APIs, so a change in this repository can break them. The `e2e_enterprise_plugins` job in [`tests.yml`](https://github.com/strapi/strapi/blob/develop/.github/workflows/tests.yml) runs the [`enterprise-plugins`](https://github.com/strapi/strapi/blob/develop/tests-next/ui/tests/enterprise-plugins) domain of the ui suite (`tests-next/ui`, see its [README](https://github.com/strapi/strapi/blob/develop/tests-next/ui/README.md)) twice: with the oldest version of each plugin that we support, and with the latest published version.

## When the job runs

- On pull requests from a branch of `strapi/strapi`.
- On pushes to `develop` and `main`.

Pull requests from forks skip the job because GitHub gives no secrets to fork runs, so the job cannot install the plugins.

The job blocks only release pull requests (from or to a `releases/*` branch). On other pull requests, a failure shows in the checks but does not block the merge.

## Keep the code of the plugins private

The code of the Enterprise plugins is not public. Keep these rules when you change the job:

- Never allow the job to run on third-party code that no maintainer has reviewed.
- Never save the plugins in caches or artifacts: that would make their code public.

## Run the tests locally

You need a Strapi license that includes the features of the Enterprise plugins, such as `cms-byok-ai` for BYOK.

Strapi checks the license online in this job, unlike the other EE jobs of the ui suite, which set `STRAPI_DISABLE_LICENSE_PING=true`. Offline, a gold license gets the gold default features, and they lack `cms-byok-ai`. Don't set the variable when you run these tests locally.

1. Install the plugins once, in any directory outside the repository. Use `latest`, or `oldest` for the oldest versions that we support:

   ```shell
   export STRAPI_LICENSE="<your license>"
   tests-next/ui/scripts/install-enterprise-plugins.sh latest "$HOME/.strapi-e2e/enterprise-plugins"
   ```

2. Run the domain in the Enterprise Edition, from the repo root:

   ```shell
   export STRAPI_ENTERPRISE_PLUGINS_PATH="$HOME/.strapi-e2e/enterprise-plugins"
   STRAPI_TEST_EDITION=ee yarn nx run @strapi/tests-e2e:test -- --project=chromium tests/enterprise-plugins
   ```

When `STRAPI_ENTERPRISE_PLUGINS_PATH` is set, the global setup of the ui suite ([`setup/extra-plugins.ts`](https://github.com/strapi/strapi/blob/develop/tests-next/ui/setup/extra-plugins.ts)) enables in its app every Strapi plugin installed there, with its config from [`plugins-config.ts`](https://github.com/strapi/strapi/blob/develop/tests-next/ui/tests/enterprise-plugins/plugins-config.ts), before the admin panel is built, so the bundle has their admin code. Installing another version in the same directory rebuilds the admin panel on the next run. Without it, the tests of the domain are skipped, and the app goes back to its own plugins on the next run. CE runs leave the domain out: its tests are tagged `@ee`.

The CI job also sets `TESTS_REQUIRE_ENTERPRISE_PLUGINS=true`: the run then fails when `STRAPI_ENTERPRISE_PLUGINS_PATH` is unset, or when no test of the domain ran (all skipped, for example because the license lacks a feature).

The BYOK tests start a mock provider on port 8900, so run them with one worker per machine, or `--workers=1` with `--repeat-each`.

## Add an Enterprise plugin

1. Add its package to [`tests-next/ui/scripts/install-enterprise-plugins.sh`](https://github.com/strapi/strapi/blob/develop/tests-next/ui/scripts/install-enterprise-plugins.sh), with the oldest version that we support.
2. Add its configuration to `tests-next/ui/tests/enterprise-plugins/plugins-config.ts`, under its Strapi plugin name.
3. Add its tests to the `enterprise-plugins` domain of the ui suite, tagged `@ee`, with the skip of [`byok.ui-test.ts`](https://github.com/strapi/strapi/blob/develop/tests-next/ui/tests/enterprise-plugins/byok.ui-test.ts) and the license features they need in `requires`.
