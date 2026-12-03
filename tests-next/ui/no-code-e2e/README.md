# No-code E2E (PoC)

QA engineers write ui test scenarios in Markdown ([`../scenarios`](../scenarios/README.md)).
CI workflows run Claude Code to turn them into Playwright specs, keep the specs green when the UI
changes, and open a Linear issue when a spec catches what looks like a regression.

The day-to-day run is plain Playwright: generated specs are committed, reviewed and run by the
`tests_next_ui` jobs like any other spec. The model is only called when a scenario changes or a
generated spec fails.

## Layout

| Path                              | What                                                             |
| --------------------------------- | ---------------------------------------------------------------- |
| `tests-next/ui/scenarios/`        | Scenarios (`.md`), written by QA engineers                       |
| `tests-next/ui/tests/generated/`  | Generated specs, at the scenario's relative path                 |
| `no-code-e2e/config.json`         | Paths, models, turn and budget caps, Linear team and project     |
| `no-code-e2e/prompts/`            | What the agents are told: shared context, generate, triage, heal |
| `no-code-e2e/scripts/`            | Orchestration, without dependencies (Node ≥ 22)                  |
| `.github/workflows/no-code-e2e-*` | The two workflows                                                |

Each generated spec starts with `// no-code-e2e: scenario=<file> id=<id> hash=<hash>`. The hash
is the scenario's: a spec is regenerated when it differs, and deleted when its scenario is gone.
A run only looks at the files, so it is idempotent whatever triggered it.

## Workflows

**PoC scope**, to keep the token use and the CI time where the PoC is tried (widening comes
after): everything runs only on PRs that add, change or delete a scenario
(`tests-next/ui/scenarios/**/*.md`). Nothing runs on `develop`, on other PRs, on branches, on a
label or by hand.

### `No-code E2E: generate`

On a PR of this repository that adds, changes or deletes a scenario (never forks or bots).

1. `plan`: lints every scenario and lists what to do. Stops there when nothing is out of date,
   which is the case after the app's own push.
2. `generate`, one scenario at a time:
   - the agent (`models.generate`) writes the spec, and Page Objects or a content type of
     `setup/schema/content-types.ts` when needed, or refuses the scenario, or asks for clarification;
   - the script stamps the header, checks the diff and runs the spec `repeatEach` times;
   - red: retried with the failure (`attempts.generate`), then once with `models.escalate`;
   - green: committed and pushed right away by the GitHub App (so `tests_next_ui` runs on it, and
     a cancelled or timed-out run keeps it). Otherwise rolled back.
   - at most `maxScenariosPerRun` per run; the report lists the ones left.
   - a deleted scenario: its spec is deleted.
3. The whole ui suite runs once, and the report is posted as a PR comment.
4. A refused scenario, or one that needs clarification, fails the job: change it or remove it.
5. **Heal**, in the same job, only when the whole ui suite ended red (a green run spends no token
   on it):
   - each failing generated spec runs again: green means flaky (Linear issue);
   - triage (`models.triage`, read-only): `locator` (the UI moved), `assertion` (the behaviour
     changed: possible regression, Linear issue) or `environment`;
   - `locator`: the healer (`models.heal`) fixes Page Objects or steps, never an assertion. Kept
     when the spec is green `repeatEach` times, the diff check passes and the whole suite turns
     green; then pushed to the PR's branch. When specs written by hand still fail, the fix is
     rolled back: those are the PR's to fix.

Linear issues go to the project of `config.json`, in its Backlog with a `[PoC]` prefix, one open
issue per scenario: a new failure comments on it. The generation and the heal each post their
own PR comment.

### `No-code E2E: check`

On every PR that adds, changes or deletes a scenario, forks included, without a model or secrets:
the scenarios are valid, each has an up-to-date spec, and no spec lost its scenario. It is red
until the generation has pushed the specs. Make it a required check to keep a scenario without
its spec out of `develop`.

## Guardrails

- **Tools**: Claude Code runs with `--permission-mode dontAsk`: reading is allowed, editing only
  in `allowedPaths` (generate or heal), and Bash only runs `scripts/run-spec.mjs`.
- **Diff check** (`lib.mjs`, `checkChanges`), without a model, on every attempt and on the whole
  run: allowed paths only; no `skip`, `fixme`, `only`, `describeOnCondition`, `waitForTimeout`,
  `networkidle` or `process.env`; no removed `expect` in a spec, except in a spec regenerated from
  a changed scenario; deletions only of generated specs. A violation rolls the changes back.
- **GitHub App**: contents and pull requests write, no workflows permission, no bypass of branch
  rules. It can't change a workflow or push to `develop`.
- **Secrets**: only for PRs from branches of this repository. The checkout keeps no credentials
  in `.git/config`; the app's token only reaches the scripts' own `git push`. Claude Code gets the
  Anthropic key only, and can't read `/proc` (its own environment). Playwright, which runs the
  code the agents write, gets no secret at all.
- **Linear**: issues are created in the project's Backlog with a `[PoC]` prefix
  (`config.json`), not in the team's Triage queue.

## Cost

- `--safe-mode`: no CLAUDE.md, skills, hooks or plugins in the agents' context;
  `prompts/context.md` carries what they need. (`--bare` would also remove the Write, Glob and
  Grep tools.)
- `run-spec.mjs` prints the end of the Playwright output and the page's accessibility snapshot at
  the failure (`error-context.md`), not the whole log. Agents explore a page with a throwaway spec
  that logs an aria snapshot, instead of a browser MCP server.
- Caps per call: `maxTurns` and `maxBudgetUsd`. The workflows cancel a run when a new push comes.
- Each run reports the cost and turns per scenario (job summary and PR comment).

## Run locally

```bash
node tests-next/ui/no-code-e2e/scripts/scenarios.mjs              # lint + plan, no model call
node --test tests-next/ui/no-code-e2e/scripts/__tests__/*.test.mjs

# Needs `yarn build`, Chromium, Claude Code (`claude`) and ANTHROPIC_API_KEY:
node tests-next/ui/no-code-e2e/scripts/generate.mjs --report /tmp/report.json --only auth-logout
node tests-next/ui/no-code-e2e/scripts/heal.mjs --report /tmp/report.json
```

`generate.mjs` and `heal.mjs` commit locally and reset the working tree of `tests-next/ui` on
failure: run them on a clean branch.
