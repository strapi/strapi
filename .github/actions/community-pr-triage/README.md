# Community PR Triage

A GitHub Action that automatically syncs community PRs from [strapi/strapi](https://github.com/strapi/strapi) to [Linear](https://linear.app) and generates weekly reports.

## How it works

```mermaid
flowchart LR
    subgraph Triggers
        A0[PR opened by\nnon-member] -->|community-label.yml| A
        A[PR labeled\n'community'] -->|community-label.yml| B
        A2[PR labeled\n'waiting on author'] -->|community-label.yml| WA
        C[Monday 9am UTC\nor manual dispatch] -->|community-pr-report.yml| D
    end

    subgraph sync-pr mode
        B[Fetch PR + files] --> E{Ticket\nexists?}
        E -->|No| F[Create CPR-NNN\nin Linear]
        E -->|Yes| G[Update labels\n+ description]
        F --> H[Post GitHub comment\nCPR-NNN]
        F --> I[Append 'Fixes CPR-NNN'\nto PR body]
        I -.->|on merge| J[Linear auto-closes\nvia GH integration]

        WA[Find Linear ticket] --> WA2[Set status:\nWaiting on Author]
    end

    subgraph weekly-report mode
        D --> M0[Maintenance pass]
        M0 -->|waiting on author\n> 14 days| M1[Switch to stale\non GitHub + Linear]
        M1 -->|stale > 14 days| M2[Close PR\nMark Linear ticket Done]
        D --> K[Fetch all open\ncommunity PRs]
        K --> L[Analyze: quick wins,\nareas, stale PRs]
        L --> M[Refresh labels\non all tickets]
        M --> N[Post Linear\nproject update]
        M -->|cron or Notion mode| O[Create Notion\nreport page]
    end
```

## Modes

| Mode            | Trigger                                | Output                                                   |
| --------------- | -------------------------------------- | -------------------------------------------------------- |
| `sync-pr`       | PR labeled `community`                 | Linear ticket, GitHub comment, PR body append            |
| `sync-pr`       | PR labeled `waiting on author`         | Linear ticket status → "Waiting on Author"               |
| `weekly-report` | Cron Monday 9am (+ Notion)             | Maintenance pass + Linear project update + Notion report |
| `weekly-report` | Manual `weekly-report` dispatch        | Maintenance pass + Linear project update only            |
| `weekly-report` | Manual `weekly-report-notion` dispatch | Maintenance pass + Linear update + Notion report         |
| `notion-report` | Manual `notion-report` dispatch        | Notion report page only                                  |

## Signals

The action applies three objective signals — no heuristic scoring:

| Signal    | Label                  | Condition                                         |
| --------- | ---------------------- | ------------------------------------------------- |
| Quick win | `quick-win`            | ≤ 100 lines changed and ≤ 5 files                 |
| Stale     | `stale`                | No GitHub activity for > 30 days                  |
| Area      | e.g. `content-manager` | From `source:` GitHub label or changed file paths |

Labels are refreshed on all open tickets each weekly run so they stay accurate as PRs age.

## Waiting on author pipeline

When a PR needs a response from the contributor:

1. Manually add the `waiting on author` GitHub label
2. Linear ticket status is immediately set to **Waiting on Author**
3. After **14 days** with no response → label switches to `stale`, Linear status reverts to **Todo**
4. After **14 more days** stale → PR is closed, Linear ticket is marked **Done**

Only PRs that went through this pipeline are auto-closed. Activity-based stale PRs (flagged by the 30-day inactivity check) are not affected.

## Workflows

`community-label.yml` and the "waiting on author" jobs of `community-pr-lifecycle.yml` run on `workflow_run`, not `pull_request_target`. `pr-event.yml` records each PR event in its run name, and `.github/actions/read-pr-event` checks it against the PR, at the commit the run ran for, before a job acts on it.

`pr-event.yml` misses some events. GitHub does not run `pull_request` workflows for a PR with a merge conflict, and a run for a fork PR waits until a maintainer approves it. Hourly scheduled jobs catch up on the events of the last 2 days: `community-label.yml` labels and syncs community PRs that have no triage comment since the label, and `community-pr-lifecycle.yml` posts the missed "waiting on author" comment. The catch-up can take up to 90 minutes.

A delayed run and the catch-up can pick the same PR, so the jobs that act run one at a time per PR (a `concurrency` group) and check the PR again before they act: a job skips a label that the bot already handled since it was added. After each `sync-pr`, the "Mark the PR as synced" step (`mark-synced.mjs`) edits the bot's triage comment, or posts one when the Linear ticket already existed without one. That comment tells the other jobs that the PR was synced since the label was added.

**`community-label.yml`** — has two jobs:

- `find`: lists the PRs to sync.
  - When a PR is **opened** targeting the default branch, it adds the `community` label if the author is not an org member/owner/contributor (bots are skipped). It leaves a PR alone when the label was already added or removed.
  - When `community` is applied to a PR, it lists that PR.
  - Hourly, it lists the PRs of the last 2 days whose opened or labeled event was missed, and adds `community` where needed.
- `sync`: for each listed PR, one at a time per PR, checks that the PR still needs a sync, runs `sync-pr` mode, then marks the PR as synced.

**`community-pr-report.yml`** — runs every Monday at 9am UTC with Notion enabled. Manual dispatch supports three options: `weekly-report` (Linear only), `weekly-report-notion` (Linear + Notion), `notion-report` (Notion only).

## Secrets

| Secret               | Notes                                              |
| -------------------- | -------------------------------------------------- |
| `LINEAR_API_KEY`     | Personal API key                                   |
| `LINEAR_CPR_TEAM_ID` | CMS-Community-PRs team (triage tickets live here)  |
| `LINEAR_CMS_TEAM_ID` | CMS team (used to detect which PRs were picked up) |
| `LINEAR_PROJECT_ID`  | Project that receives weekly update posts          |
| `NOTION_API_KEY`     | Integration token                                  |
| `NOTION_DATABASE_ID` | Target database for report pages                   |

`GITHUB_TOKEN` is provided automatically by GitHub Actions.

## Action structure

```
.github/actions/community-pr-triage/
├── action.yml          # Input definitions
├── package.json
├── tsconfig.json
├── tsup.config.ts
├── src/
│   ├── index.ts        # Entry point — routes by mode
│   ├── modes/
│   │   ├── sync-pr.ts
│   │   ├── weekly-report.ts  # includes maintenance pass
│   │   └── notion-report.ts
│   └── lib/
│       ├── github.ts   # Octokit wrapper
│       ├── linear.ts   # Linear SDK wrapper
│       ├── notion.ts   # Notion client
│       ├── analyzer.ts # quick-win / area / stale detection
│       └── types.ts
└── dist/
    └── index.cjs       # Compiled bundle (committed)
```
