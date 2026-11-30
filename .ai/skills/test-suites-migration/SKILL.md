---
name: test-suites-migration
description: Use when migrating a test domain from `tests/` to `tests-next/`, or when deciding whether a new API, E2E or CLI test goes in `tests/` or `tests-next/` while both exist. Not for writing a test in a domain already in `tests-next/` (use the `test-suites` skill).
---

# Test suites migration (`tests/` → `tests-next/`)

The suites of `tests/` move to `tests-next/` domain by domain. This skill holds the rules of that move, and goes away with `tests/`. To write the tests themselves, use the `test-suites` skill.

## 1. Find where the domain lives

Migration is per suite (api, ui, cli). In each suite, a domain (`settings`, `i18n`, `content-releases`…) lives in exactly one tree: `tests/` or `tests-next/`.

A domain is migrated in a suite when `tests-next/<suite>/tests/<domain>/` exists and the suite's old folders are gone:

| Suite | Old folders                                                            |
| ----- | ---------------------------------------------------------------------- |
| ui    | `tests/e2e/tests/<domain>`                                             |
| api   | `tests/api/core/<domain>`, `tests/api/plugins/<domain>`                |
| cli   | `tests/cli/tests/strapi/<domain>`, `tests/cli/tests/create-strapi-app` |

Old folder names can differ from the domain (`media-library` and `upload`): match by what the tests cover, and ask when unsure.

Some folders of `tests-next/<suite>/tests/` test the suites themselves and are not domains: `app/`, `db/`, `edition/`, `scaffold/`, `seed/`, `test-plugin/`, `scenarios/` (api), `auth/` and `fixtures/` (ui). `ui/tests/auth/` checks the role login fixture: a new login test goes where the login domain lives (`tests/e2e/tests/admin/` until `admin` is migrated in ui).

## 2. Decide where a new test goes

- Migrated domain: in `tests-next/`, with the `test-suites` skill.
- Not migrated yet, including a domain with no tests yet: in `tests/`, with the old patterns.
- Migration PR open for the domain: stop and tell the user. New tests for that domain are agreed with the PR's author and migrated in the same PR. Find such a PR by the paths it adds:

```bash
gh pr list --repo strapi/strapi --state open --limit 1000 --json number,title,files \
  --jq '[.[] | select(any(.files[]; .path | startswith("tests-next/<suite>/tests/<domain>/"))) | {number, title}]'
```

`[]` means no open migration PR for that domain. Keep `--limit` above the number of open PRs.

## 3. Migrate a domain

Moved, not rewritten: a migrated test keeps its name, tags, intent and assertions. Only what the new suite does differently changes (setup, selectors, waits), with the `test-suites` skill. Do not port the old helpers. ui: follow [Migrating a domain](../../../tests-next/ui/README.md#migrating-a-domain) too.

Delete the legacy files in the same PR. Done when each old test is migrated, or named in the PR description with the reason it was dropped, and the old folders are gone.

Known gap: the `tests_next_*` CI jobs run only on `tests-next/**` changes (`tests_next` in `.github/filters.yaml`), not on `packages/` changes, and in CE only. A migrated domain's tests don't run on a package change yet. This is tracked on its own: don't change CI in a migration PR.

## Checklist

- [ ] The domain is migrated in this suite by this PR: each old test is migrated or named in the PR description, and the old folders are deleted.
- [ ] No open migration PR adds `tests-next/<suite>/tests/<domain>/` (or the user agreed with its author).
- [ ] The `test-suites` checklist passes for the migrated tests.
