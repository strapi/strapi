# Strapi Monorepo — Agent Guide

Strapi is an open-source headless CMS.
Yarn workspaces + Nx monorepo. Node ≥22 ≤26, Yarn 4.
Target branch: `develop` (not `main`). All PRs go to `develop`.

---

## Repository Structure

```
packages/core/       # Framework: strapi, admin, database, content-manager, types, utils…
packages/plugins/    # Official plugins: users-permissions, i18n, graphql, documentation…
packages/providers/  # Email + upload provider implementations
packages/utils/      # Shared tooling: logger, eslint-config-custom, oxlint-config, tsconfig, vitest-config
packages/cli/        # CLI tools: create-strapi-app, cloud-cli
examples/            # Dev sandboxes only — not published, not for production fixes
docs/                # Contributor docs site (contributor.strapi.io); package docs mirror packages/ under docs/docs/packages/
tests/               # Test suites: shared/ (@strapi/tests-shared), ui/ (@strapi/tests-e2e, *.ui-test.ts),
                     #   api/ (@strapi/tests-api, *.api-test.ts), cli/ (@strapi/tests-cli, *.cli-test.ts)
                     #   migration/ (@strapi/tests-migration, v4 → v5 upgrade of examples/complex, CI migration_v5),
                     #   types/ (@strapi/tests-types, node:test type checks of the published types)
```

The following are the most important packages (not exhaustive — run `yarn workspaces list` for the full set):

| Package                            | Description                                               |
| ---------------------------------- | --------------------------------------------------------- |
| `@strapi/strapi`                   | Main framework entry point (Koa server)                   |
| `@strapi/admin`                    | React 18 admin dashboard                                  |
| `@strapi/core`                     | Core business logic                                       |
| `@strapi/database`                 | Database abstraction (MySQL, PostgreSQL, MariaDB, SQLite) |
| `@strapi/content-manager`          | Content management UI                                     |
| `@strapi/types`                    | Shared TypeScript type definitions                        |
| `@strapi/permissions`              | RBAC engine                                               |
| `@strapi/plugin-users-permissions` | JWT authentication                                        |

### Skills directories

**`.ai/skills/`** is the canonical source for committed repo skills. Each subdirectory containing a `SKILL.md` is a skill.

The AI-tooling well-known locations are **symlink targets** maintained by `yarn ai:sync`: `.agents/skills/`, `.claude/skills/`, `.cursor/skills/`.

Run `yarn ai:sync` after adding or removing a skill in `.ai/skills/` to keep all three target dirs up to date. Links are local-only (gitignored target dirs) — only `.ai/skills/` content is committed.

On **Windows**, the CLI creates directory **junctions** (no extra setup). Directory symlinks require Developer Mode or an elevated shell.

```bash
yarn ai:sync    # idempotent — create/prune .ai links in all 3 tool dirs
yarn ai:unlink  # remove only .ai-sourced links (leaves brain links intact)
yarn ai:status  # read-only report: linked / missing / conflict / stale
```

---

## Architecture

- **`Strapi` class** — The DI container and central hub. Accessed as a `strapi` parameter injected through the factory pattern (e.g. `createService(strapi)`). Never use `global.strapi` — always prefer proper dependency injection. Provides `strapi.documents`, `strapi.db`, `strapi.log`, etc. Lifecycle: Register → Bootstrap → Start → Destroy (`start()` calls `load()` internally, which runs register + bootstrap).
- **Server / Admin split** — Koa.js HTTP server (`@strapi/strapi`) + React/Redux admin (`@strapi/admin`). Packages with both concerns export dual entry points: `strapi-server` (Node.js logic) and `strapi-admin` (UI components).
- **Document Service** — The primary high-level API for content (`strapi.documents`). Replaced the legacy Entity Service. Always use this for reading/writing content — never raw DB queries unless you're working inside `@strapi/database` itself.
- **Polymorphic (morph\*) relations** — Contributor doc: [docs/docs/packages/core/database/01-relations/polymorphic-relations.md](docs/docs/packages/core/database/01-relations/polymorphic-relations.md) (storage, DB populate, and how `getDeepPopulate` / relation traversal interact with `morphToOne` and join-based morphs).
- **Plugin system** — Plugins register routes, controllers, services, content types, and middleware via the same `strapi-server` / `strapi-admin` dual structure. Official plugins live in `packages/plugins/`.
- **Content Types** — Defined using a JSON-based notation (not JSON Schema spec). In an app, each content type has a `schema.json` file — see `examples/getstarted/src/api/category/content-types/category/schema.json`; core packages define theirs in TypeScript (e.g. `packages/core/upload/server/src/content-types/file.ts`). The database layer auto-generates tables from them. Never write raw migrations for content type changes.
- **EE / CE split** — Some features are Enterprise Edition only, gated at runtime. See EE toggles in the Testing section below.
- **`@strapi/types`** — Single source of truth for shared TypeScript types. Import from here; improve these types rather than duplicating locally.
- **MCP server** — Disabled by default (`server.mcp.enabled`). Requires an admin API token; content API tokens are rejected. Endpoint is `POST /mcp`. Contributor doc: [docs/docs/packages/core/core/mcp-server.md](docs/docs/packages/core/core/mcp-server.md).

---

## Monorepo Setup

```bash
# Initial setup (run once after cloning)
yarn install
yarn setup                    # clean + build all packages; hints to run ai:sync if links are missing
yarn ai:sync          # link .ai/skills into .agents/ .claude/ .cursor/
```

### New worktree bootstrap

- In a newly created worktree, check whether `.claude/skills/git-conventions` resolves to the
  repository's `.ai/skills/git-conventions`. If the link is absent or stale, run
  `yarn setup:worktree`.
- If `.brain` exists, do not initialize or refresh it.
- If `.brain` is absent, look for the user-level `brain-start` skill.
  - If unavailable, continue silently; this is the normal external-contributor path.
  - If available, read it, resolve the CMS Brain CLI from its canonical host checkout, and run
    `"$BRAIN_CLI" refresh --project strapi/strapi`.
- If CMS Brain is installed and refresh fails, report the failure and follow the bootstrap skill's
  remediation. Only the absence of the optional skill is a clean no-op.

---

## Development

```bash
# Run the dev sandbox
cd examples/getstarted
yarn develop                  # SQLite (default)

# Start non-memory databases (postgres/mysql)
docker-compose -f docker-compose.dev.yml up -d
DB=postgres yarn develop      # PostgreSQL
DB=mysql yarn develop         # MySQL

# Watch all packages + run sandbox with admin watch (two terminals)
yarn watch                                           # terminal 1, repo root
cd examples/getstarted && yarn develop --watch-admin # terminal 2
```

---

## Build

```bash
yarn build              # all packages (code + types)
yarn build:code         # faster — skips .d.ts generation
yarn nx build @strapi/admin   # single package
```

---

## Testing

Every new API, E2E or CLI test goes in `tests/`: to write or review one, use the `test-suites` skill.

### Unit tests (fastest — run first)

Unit test files live in `__tests__/` subdirectories within each package.

```bash
yarn test:unit
yarn test:unit:watch
yarn test:unit:update         # update snapshots
```

### Frontend tests (admin panel)

Frontend test files also live in `__tests__/` within their respective packages.

```bash
yarn test:front              # run all frontend tests
yarn test:front:update       # update snapshots
```

### Type checking

```bash
yarn test:ts                 # all packages + front + back
```

### API integration tests

API integration tests live in `tests/api/tests/`, one folder per domain (`*.api-test.ts`, Vitest, one app per test file). Run `yarn build` first: the generated apps run the workspace packages from their `dist`. CI runs them in the `tests_api` job. See [tests/api/README.md](tests/api/README.md) for the rest.

```bash
yarn workspace @strapi/tests-api test                                     # SQLite
TESTS_DATABASE=postgres yarn workspace @strapi/tests-api test
TESTS_DATABASE=mysql yarn workspace @strapi/tests-api test
yarn workspace @strapi/tests-api test tests/core/upload                   # one folder or file
STRAPI_TEST_EDITION=ee STRAPI_LICENSE=… yarn workspace @strapi/tests-api test  # EE
```

### CLI tests

CLI tests live in `tests/cli/tests/` (Vitest, `*.cli-test.ts`). Run `yarn build` first: the generated apps run the workspace packages from their `dist`. CI runs them in the `tests_cli` job. See [tests/cli/README.md](tests/cli/README.md) for the rest.

```bash
yarn nx run @strapi/tests-cli:test                            # SQLite
TESTS_DATABASE=postgres yarn nx run @strapi/tests-cli:test
TESTS_DATABASE=mysql yarn nx run @strapi/tests-cli:test
```

### E2E tests (Playwright)

E2E tests live in `tests/ui/tests/`, one folder per domain (`*.ui-test.ts`). Run `yarn build` first. CI runs them in the `tests_ui` job. See [tests/ui/README.md](tests/ui/README.md) for the rest.

```bash
yarn playwright install chromium webkit                                   # once per Playwright version
yarn nx run @strapi/tests-e2e:test                                        # all tests, Chromium
yarn nx run @strapi/tests-e2e:test -- --project=chromium tests/app        # one folder
TESTS_WEBKIT=true yarn nx run @strapi/tests-e2e:test -- --project=webkit  # WebKit
STRAPI_TEST_EDITION=ee STRAPI_LICENSE=… yarn nx run @strapi/tests-e2e:test  # EE: @ee and @smoke tests
```

### EE toggles

- `STRAPI_TEST_EDITION=ee` with `STRAPI_LICENSE`: runs the `tests/` suites as Enterprise

### Pre-PR checklist

All tests must pass before merging. Run at minimum:

```bash
yarn test:unit && yarn test:front && yarn test:ts && yarn lint && yarn prettier:check
```

After a type change, also run `yarn build && yarn test:types:strict-off --build-base`: `yarn test:ts` does not check strict-off parity with the merge base.

E2E (`yarn nx run @strapi/tests-e2e:test`) is slow; CI runs it (`tests_ui`) on every PR that changes packages, tests or CI files.

**When to add or update tests:** Always for bug fixes (reproduce the bug first). For features, add tests when they cover meaningful behaviour — not just to hit coverage numbers. When changing existing behaviour, update the affected tests to match.

---

## Quality Gates

### Commits

Must follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) (enforced by Husky `commit-msg` hook and CI via `commitlint`). Format:

```
<type>(<optional-scope>): <description>
```

Valid types: `feat` `fix` `chore` `ci` `docs` `enhancement` `test` `revert` `security` `future` `release`

**Examples:**

```bash
feat(content-manager): add bulk delete action
fix(database): relation order is lost during publish
chore(admin): migrate data-fetching to react-query
```

Use `yarn commit` for an interactive prompt. Run `yarn version:check` if you've touched any `package.json`.

### TypeScript

- Import types from `@strapi/types` — extend or improve them rather than duplicating locally.
- Never use `any` when a proper type exists or can be reasonably defined. Prefer `unknown` otherwise.
- Type entity identifiers with `Data.ID` (numeric/db `id`) and `Data.DocumentID` (`documentId`) from `import type { Data } from '@strapi/types'` — never raw `string`, `number` or `string | number`. A value that can be either is `Data.ID | Data.DocumentID`. They may become branded types later, so raw primitives would break.
- Type schema uids with `UID.ContentType` (content types), `UID.Component` (components) and `UID.Schema` (either) from `import type { UID } from '@strapi/types'`; use `UID.CollectionType` / `UID.SingleType` only when the kind matters — never raw `string`, except in the packages `@strapi/types` itself depends on (`@strapi/utils`, `@strapi/database`, `@strapi/logger`, `@strapi/permissions`; see its `package.json`), which can't import it without a cycle. Uids that may not be registered yet (e.g. in the Content-Type Builder) are `Internal.UID.*`.
- Give uids and ids their type where the value comes from — annotate params, fields and test fixtures (`const uid: UID.ContentType = 'api::article.article'`) — instead of casting with `as UID.*` / `as Data.ID`. In tests, type each fixture, mock argument and expected response with the contract it stands for (annotation or `satisfies`): an untyped `{ uid: 'api::article.article' }` widens `uid` to `string`. For request params, annotate the destructure at the controller boundary (`const { model }: { model: UID.ContentType } = ctx.params`) rather than casting; the annotation is not a runtime check, so still resolve the uid and fail when it is unknown (as `packages/core/content-manager/server/src/middlewares/routing.ts` does with a 404). Cast only other values from outside the type system: request bodies, DB rows (morph `type` columns, lifecycle `event.model.uid`), stored JSON, and callbacks typed as `string` in the packages above. Existing casts in the codebase are not a precedent.
- Strict types: server packages type-check their sources with strict types on (`yarn test:ts`) and emit their published declarations with strict types off (`yarn build`), so code must compile in both programs. Without strict types, the types of `@strapi/strapi` and `@strapi/types` print as on `develop`, and no published type narrows. Before you change an exported type of `@strapi/types` or `@strapi/strapi`, an `IsStrict` gate, or a contract under `server/src/types/`, read the [TypeScript guide](docs/docs/contributing/05-typescript.md) and use the `strict-types-programs` and `package-server-contracts` skills.
- A type change does not change runtime behavior. If a correct type needs a JavaScript change, make that change first, in its own fix PR with a test.
- Type from runtime evidence: a test or a recorded run that reads the real value. Do not copy a shape from a `@types/*` package or another type without checking it against the installed version.
- Do not silence a type error with `as unknown as`, `@ts-expect-error` or a non-null assertion (`!`). Only the casts in the guide's [Casts](docs/docs/contributing/05-typescript.md#casts) section are accepted, each with a comment that says why. They include a root lookup in package code, also of another package's service, cast to the contract its owner registers, and a partial test double cast to its type. Tests follow the same rules: never `as any`.
- Run `yarn test:ts` before pushing.

### Linting & Formatting

```bash
yarn lint           # ESLint across all packages
yarn lint:fix       # auto-fix
yarn format         # Prettier (2-space indent, single quotes, semicolons, trailing commas, arrow parens, 100-char width, LF)
yarn prettier:check # check only
```

---

## Security

- Never commit secrets, credentials, or API keys.
- Never disable or weaken authentication/authorization checks.
- Use parameterized queries — never interpolate user input into raw SQL or database queries.
- Validate and sanitize all user input at controller/service boundaries.
- When working with EE-gated features, do not bypass license checks.

---

## PR Guidelines

- Branch from `develop`, target `develop` — never `main`.
- Link the issue you're fixing in the description.
- All tests must pass before merging.
- PR description must follow [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md) — do not invent your own sections.

---

## Notes for Agents

- **`examples/`** apps are sandboxes only — use them to reproduce and test fixes, never commit changes to them unless specifically asked to do so. **Exception:** `examples/complex` is the **migration test fixture** (schemas, seeds, `scripts/validate-migration.ts`, DB tooling); CI runs `migration_v5` against it via `tests/migration/`. It may relocate under `tests/migration/` in the future. **Exception:** `examples/strict-types` is the **strict types CI fixture**, run by `yarn test:types:example`.
- **Workspace deps** — internal `packages/` deps reference each other with pinned semver versions (e.g. `"5.42.0"`), not `workspace:*`. The `workspace:*` protocol is only used in `examples/` apps, the private `tests/*` test workspaces (never published, so they follow the workspace instead of a release version), and some root devDeps.
- **Entity Service is deprecated** — always use the Document Service (`strapi.documents`) for content operations.
- **Lifecycle phases** — `strapi.isLoaded` becomes `true` only when `load()` finishes, so it is `false` in every `register` and `bootstrap` function. Services and plugins are available from `register` on, but `strapi.db.query()`, `strapi.documents(uid)` methods and `strapi.store` work only from `strapi.db.init()` on (see the "Ready from" table of the page below). Query the database from a `bootstrap` function or later, never from `register`: models exist after `strapi.db.init()` and tables after `strapi.db.schema.sync()`, both early in the bootstrap phase. See [docs/docs/architecture/02-server-lifecycle.md](docs/docs/architecture/02-server-lifecycle.md).
- **Contributor docs** — Knowledge about how internals work lives in `docs/docs/packages/<repo path>/` (one folder per package, mirrors `packages/`) and `docs/docs/architecture/` (topics that cross packages). Read the page of a package before you change it. When you change behavior that a page describes, update the page or set `status: needs-review` in its frontmatter with a `review_notes` item. See [docs/AGENTS.md](docs/AGENTS.md) and the `contributor-docs` skill.
