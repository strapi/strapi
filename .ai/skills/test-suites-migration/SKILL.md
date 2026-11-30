---
name: test-suites-migration
description: Use when migrating a test domain from `tests/` to `tests-next/`, or when deciding whether a new API or E2E test goes in `tests/` or `tests-next/` while both exist. Not for writing a test in a domain already in `tests-next/` (use the `test-suites` skill).
---

# Test suites migration (`tests/` → `tests-next/`)

## Where a domain lives

Migration is per suite (api, ui). In each suite, a domain (`settings`, `i18n`, `content-releases`…) lives in one tree:

- its old folder: ui `tests/e2e/tests/<domain>`, api `tests/api/core/<domain>` or `tests/api/plugins/<domain>`;
- or its new folder, at the same path under `tests-next/<suite>/tests/` ("Same place, new suffix" in the suite README).

Old names can differ from the domain (`media-library` and `upload`): match by what the tests cover, and ask when unsure. Folders that test the suite or its helpers (`app/`, `db/`, `edition/`, `requests/`, `fixtures/`, `auth/`…) are not domains.

## Where a new test goes

- Domain in `tests-next/`: there, with the `test-suites` skill.
- Domain still in `tests/`, or with no tests yet: in `tests/`, with the old patterns.
- Migration PR open for the domain: stop and tell the user. New tests for that domain are agreed with the PR's author and migrated in that PR. Find such a PR by the paths it changes (`[]` means none; keep `--limit` above the number of open PRs):

```bash
gh pr list --repo strapi/strapi --state open --limit 1000 --json number,title,files \
  --jq '[.[] | select(any(.files[]; .path | startswith("tests-next/<suite>/tests/<path>/"))) | {number, title}]'
```

## Migrate a domain

Follow the suite README: ui [Migrating a domain](../../../tests-next/ui/README.md#migrating-a-domain), api [Migrating a domain](../../../tests-next/api/README.md#migrating-a-domain) and [Coming from `tests/api`](../../../tests-next/api/README.md#coming-from-testsapi). Write the new tests with the `test-suites` skill. Don't change CI in a migration PR.
