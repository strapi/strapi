---
name: test-suites-migration
description: Use when an open PR, a branch or a request still adds or changes a test under the deleted `tests/` folder (`tests/e2e/tests/`, `tests/api/`), to move it to `tests-next/`. Not for writing a new test (use the `test-suites` skill).
---

# Test suites migration (old `tests/` → `tests-next/`)

The legacy `tests/` folder is deleted: the ui and api suites live in `tests-next/`, and every new test goes there, with the `test-suites` skill.

## Where a domain lives

In each suite (api, ui), a domain (`settings`, `i18n`, `content-releases`…) is at the path its old folder had, under `tests-next/<suite>/tests/` ("Same place, new suffix" in the suite README):

- ui: `tests/e2e/tests/<domain>` → `tests-next/ui/tests/<domain>`;
- api: `tests/api/core/<domain>` or `tests/api/plugins/<domain>` → `tests-next/api/tests/core/<domain>` or `tests-next/api/tests/plugins/<domain>`.

Old names can differ from the domain (`media-library` and `upload`): match by what the tests cover, and ask when unsure. Folders that test the suite or its helpers (`app/`, `db/`, `edition/`, `requests/`, `fixtures/`, `auth/`…) are not domains.

## Open PRs that still target `tests/`

A test an open PR adds under `tests/e2e/tests/` or `tests/api/` moves to `tests-next/` in that PR: the old runners are gone, so CI no longer runs it, and `scripts/check-legacy-test-paths.mjs` fails the PR until it moves. The same check fails a new file anywhere under `tests/`, and a `tests-next` api, ui or cli file that does not end in `.api-test.ts`, `.ui-test.ts` or `.cli-test.ts`. Find such PRs by the paths they change (`[]` means none; keep `--limit` above the number of open PRs):

```bash
gh pr list --repo strapi/strapi --state open --limit 1000 --json number,title,files \
  --jq '[.[] | select(any(.files[]; .path | startswith("tests/api/") or startswith("tests/e2e/tests/"))) | {number, title}]'
```

## Move a test

Follow the suite README: ui [Migrating a domain](../../../tests-next/ui/README.md#migrating-a-domain), api [Migrating a domain](../../../tests-next/api/README.md#migrating-a-domain) and [Coming from `tests/api`](../../../tests-next/api/README.md#coming-from-testsapi). Write the new test with the `test-suites` skill. Keep its assertions, and check that it can fail. Don't change CI in a migration PR.
