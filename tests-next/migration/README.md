# Migration integration tests

End-to-end **v4 seed → workspace** checks on the monorepo migration test fixture at [`examples/complex`](../../examples/complex/README.md).

## Test fixture

The **Strapi app, schemas, seeds, validators, and DB tooling** live in [`examples/complex/`](../../examples/complex/README.md) (workspace name `complex`). This directory (`tests-next/migration/`) owns the **runner and CI wiring** only.

The fixture path is historical; we may relocate it under `tests-next/migration/` later. Until then, CI watches both trees — see [When `migration_v5` runs](#when-migration_v5-runs) and [`.github/filters.yaml`](../../.github/filters.yaml).

## Requirements

- **`--initial <version>`** — starting Strapi npm version (**required** unless you pass **`--scenario`**). Use **`legacy`** for the latest v4 line (`@strapi/strapi@legacy`), or an explicit semver (e.g. `4.26.2`). Final app is **always workspace** (this monorepo).
- Optional **`--scenario`** — load [`scenarios/v4-to-head.json`](scenarios/v4-to-head.json) instead of CLI flags.

Hands-on commands: [examples/complex/README.md — Automated migration test](../../examples/complex/README.md). CI triggers and path filters are documented **below**.

## Quick reference

```bash
# Fast local smoke (~1–2 min when dist is warm)
yarn test:migrations:smoke

# Plan only (seconds; no installs; `legacy` needs npm)
yarn test:migrations:plan --initial legacy

# Full local run (sqlite default; add --skip-build when already built)
yarn test:migrations --initial legacy --database sqlite --skip-build

# Same as CI path (named scenario)
yarn test:migrations --scenario tests-next/migration/scenarios/v4-to-head.json
```

Fixture unit tests (fast guards for spec/validators and v4 scaffold templates).
Run via `yarn test:migrations:unit` (also in CI `migration_v5`); not part of nx `test:unit`:

```bash
yarn test:migrations:unit
```

Optional checkpoints: [`CHECKPOINTS.md`](CHECKPOINTS.md).

## CI (GitHub Actions)

Job **`migration_v5`** in [`.github/workflows/tests.yml`](../../.github/workflows/tests.yml) runs:

```bash
yarn test:migrations --initial legacy --initial-node 20 --workspace-node 22 --database <matrix> --skip-build
```

on **sqlite**, **postgres**, **mysql**, and **mariadb** (Node **20** via `V4_NODE_DIR` for the standalone v4 baseline install/seed; Node **22** for the monorepo install/build, unit tests, and workspace v5 validation). **`legacy`** resolves to the latest Strapi v4 from npm (`@strapi/strapi@legacy`). The step uses **`timeout 25m`**.

### CI parity (local vs GitHub)

- Nested `yarn install` in ephemeral apps (`.migration-v5/`) uses an empty **`yarn.lock`** (standalone project marker) plus **`YARN_ENABLE_IMMUTABLE_INSTALLS=false`** so PR hardened mode does not fail with `YN0028` when the lockfile is populated.
- CI also sets **`YARN_ENABLE_IMMUTABLE_INSTALLS: false`** and **`V4_NODE_DIR`** (pointing at the Node 20 bin dir) on the job, and passes **`--initial-node 20 --workspace-node 22`**.
- **Postgres / MySQL / MariaDB** matrix legs start DB containers via `examples/complex/docker-compose.dev.yml`. CI sets **`STRAPI_BENCH_RUNTIME=docker`** (and `compose.ts` prefers Docker when **`GITHUB_ACTIONS=true`**) because Podman is often installed on runners but not running.
- Locally on Node 22+, pass `--v4-node-dir <path-to-node-20-bin>` (or `V4_NODE_DIR=...`) to mirror CI without switching the monorepo off Node 22+.

### When `migration_v5` runs

Job **`migration_v5`** runs when either the **`migrations`** or **`global`** path filter matches the PR/push diff. Exact globs are defined only in [`.github/filters.yaml`](../../.github/filters.yaml).

The filter includes `packages/core/database/**`. The upgrade boots workspace database code, and this job is the only MariaDB run. A database change that does not touch `tests-next/migration` still runs the matrix.

## Implementation

- Runner: [`scripts/run-migration-scenario.ts`](scripts/run-migration-scenario.ts)
- Version aliases: [`framework/resolve-strapi-version.ts`](framework/resolve-strapi-version.ts)
- Fixture spec + validators: [`fixture/`](fixture/)
- Canonical scenario: [`scenarios/v4-to-head.json`](scenarios/v4-to-head.json)
