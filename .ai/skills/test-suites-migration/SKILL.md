---
name: test-suites-migration
description: Use when an open PR, a branch or a request still adds or changes a test at a legacy path (the deleted API, E2E or CLI suites of `tests/`, or `tests-next/`, now `tests/`), to move it into its suite. Not for writing a new test (use the `test-suites` skill).
---

# Test suites migration (legacy paths → `tests/`)

The legacy API, E2E and CLI suites are deleted, and `tests-next/` was renamed `tests/`. Every new test goes in a suite of `tests/`, with the `test-suites` skill.

## Where a domain lives

In the api and ui suites, a domain (`settings`, `i18n`, `content-releases`…) is at the path its old folder had, under `tests/<suite>/tests/` ("Same place, new suffix" in the suite README):

- ui: `tests/e2e/tests/<domain>` → `tests/ui/tests/<domain>`;
- api: `tests/api/core/<domain>` or `tests/api/plugins/<domain>` → `tests/api/tests/core/<domain>` or `tests/api/tests/plugins/<domain>`;
- cli: `tests/cli/tests/create-strapi-app` → `tests/cli/tests/create-strapi-app`, `tests/cli/tests/strapi/data-transfer` → `tests/cli/tests/data-transfer`, and the `strapi` command tests → `tests/cli/tests/strapi`, grouped by command (the `*-list` tests in `list.cli-test.ts`, the admin user commands in `admin-users.cli-test.ts`).

Old names can differ from the domain (`media-library` and `upload`): match by what the tests cover, and ask when unsure. Folders that test the suite or its helpers (`app/`, `db/`, `edition/`, `requests/`, `fixtures/`, `auth/`…) are not domains.

## Open PRs that still target a legacy path

`scripts/check-legacy-test-paths.mjs` fails a PR that adds a file at a legacy path:

- **A test of a legacy suite** (under `tests/e2e/`, a `*.test.api.(js|ts)` under `tests/api/`, a `*.test.cli.(js|ts)` under `tests/cli/`): the old runners are gone, so nothing runs it. Move it in that PR (below).
- **A file under `tests-next/`** (a PR opened before the rename): rebase it on `develop`. Git follows the rename: changes to existing files land in `tests/`. A file the PR adds in a folder that existed before the rename stops the rebase with `CONFLICT (file location)`, already moved to the path under `tests/` that the message suggests: check that `git status` lists it there, `git add` it and continue. A file in a new folder stays under `tests-next/` with no conflict: move it with the `git mv` the check prints. The check also fails on any file under `tests-next/` that is already on `develop`, so a stray one fails every PR until it is moved.

Find such PRs by the paths they change (`[]` means none; keep `--limit` above the number of open PRs):

```bash
gh pr list --repo strapi/strapi --state open --limit 1000 --json number,title,files \
  --jq '[.[] | select(any(.files[]; .path | startswith("tests-next/") or startswith("tests/e2e/") or (startswith("tests/api/") and test("\\.(test|spec)\\.api\\.(js|ts)$")) or (startswith("tests/cli/") and test("\\.test\\.cli\\.")))) | {number, title}]'
```

## Move a test

Follow the suite README: ui [Migrating a domain](../../../tests/ui/README.md#migrating-a-domain), api [Migrating a domain](../../../tests/api/README.md#migrating-a-domain) and [Coming from the legacy API suite](../../../tests/api/README.md#coming-from-the-legacy-api-suite), cli [its README](../../../tests/cli/README.md). Write the new test with the `test-suites` skill. Keep its assertions, and check that it can fail. Don't change CI in a migration PR.
