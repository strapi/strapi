---
name: test-suites-migration
description: Use when migrating a test domain from `tests/` to `tests-next/`, or when a new API or E2E test, or an open PR, still targets `tests/`. Not for writing a test in a domain already in `tests-next/` (use the `test-suites` skill).
---

# Test suites migration (`tests/` → `tests-next/`)

## Where a domain lives

Migration is per suite (api, ui). In each suite, a domain (`settings`, `i18n`, `content-releases`…) lives in one tree:

- its old folder: ui `tests/e2e/tests/<domain>`, api `tests/api/core/<domain>` or `tests/api/plugins/<domain>`;
- or its new folder, at the same path under `tests-next/<suite>/tests/` ("Same place, new suffix" in the suite README).

Old names can differ from the domain (`media-library` and `upload`): match by what the tests cover, and ask when unsure. Folders that test the suite or its helpers (`app/`, `db/`, `edition/`, `requests/`, `fixtures/`, `auth/`…) are not domains.

## Where a new test goes

- `tests/` has no ui or api tests left: every new test goes in `tests-next/`, with the `test-suites` skill, in its domain's folder (a new folder for a new domain).
- An open PR that still adds a test under `tests/e2e/tests/` or `tests/api/`: the test moves to `tests-next/` in that PR (CI fails it until then: `scripts/check-legacy-test-paths.mjs`). Find such PRs by the paths they change (`[]` means none; keep `--limit` above the number of open PRs):

```bash
gh pr list --repo strapi/strapi --state open --limit 1000 --json number,title,files \
  --jq '[.[] | select(any(.files[]; .path | startswith("tests/api/") or startswith("tests/e2e/tests/"))) | {number, title}]'
```

## Migrate a domain

Follow the suite README: ui [Migrating a domain](../../../tests-next/ui/README.md#migrating-a-domain), api [Migrating a domain](../../../tests-next/api/README.md#migrating-a-domain) and [Coming from `tests/api`](../../../tests-next/api/README.md#coming-from-testsapi). Write the new tests with the `test-suites` skill. Don't change CI in a migration PR.
