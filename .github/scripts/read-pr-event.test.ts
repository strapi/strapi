import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import check from '../actions/read-pr-event/check.cjs';

const { parseRunName, sameBranch, readPrEvent } = check;

const BOT = 'github-actions[bot]';
const MARKER = 'triage board';

const run = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  event: 'pull_request',
  conclusion: 'success',
  display_title: 'labeled/community (PR #42)',
  head_repository: { full_name: 'someone/strapi' },
  head_branch: 'fix-bug',
  ...overrides,
});

const pr = (overrides: Record<string, unknown> = {}) => ({
  number: 42,
  state: 'open',
  head: { repo: { full_name: 'someone/strapi' }, ref: 'fix-bug' },
  base: { ref: 'develop' },
  user: { login: 'someone' },
  author_association: 'NONE',
  labels: [{ name: 'community' }],
  ...overrides,
});

interface Fake {
  pr?: ReturnType<typeof pr> | null;
  events?: Array<{ event: string; label?: { name: string }; created_at: string }>;
  comments?: Array<{ user: { login: string }; body: string; updated_at: string }>;
}

/** Fake actions/github-script arguments. Records the notices, so a test can read why it skipped. */
const scriptArgs = (workflowRun: ReturnType<typeof run>, fake: Fake = {}) => {
  const notices: string[] = [];
  const listEvents = async () => fake.events ?? [];
  const listComments = async ({ since }: { since?: string }) =>
    (fake.comments ?? []).filter((c) => !since || c.updated_at >= since);
  const github = {
    rest: {
      pulls: {
        get: async () => {
          if (fake.pr === null) throw Object.assign(new Error('Not Found'), { status: 404 });
          return { data: fake.pr ?? pr() };
        },
      },
      issues: { listEvents, listComments },
    },
    paginate: async (fn: (params: any) => Promise<unknown[]>, params: unknown) => fn(params),
  };
  const core = {
    notice: (message: string) => notices.push(message),
    warning: () => {},
  };
  const context = {
    eventName: 'workflow_run',
    payload: { workflow_run: workflowRun },
    repo: { owner: 'strapi', repo: 'strapi' },
  };
  return { args: { github, core, context }, notices };
};

const options = { allowedActions: ['labeled'], wantedLabel: 'community', marker: MARKER };

describe('parseRunName', () => {
  it('reads the action, label and PR number', () => {
    assert.deepEqual(parseRunName('labeled/waiting on author (PR #7)'), {
      action: 'labeled',
      label: 'waiting on author',
      number: 7,
    });
  });

  it('reads an event without a label', () => {
    assert.deepEqual(parseRunName('opened/ (PR #7)'), { action: 'opened', label: '', number: 7 });
  });

  it('refuses a name that does not describe an event', () => {
    assert.equal(parseRunName('Fix the bug'), null);
    assert.equal(parseRunName('labeled/community (PR #7) extra'), null);
    assert.equal(parseRunName(undefined), null);
  });
});

describe('sameBranch', () => {
  it('accepts the same repository and branch', () => {
    assert.equal(sameBranch(pr(), run()), true);
  });

  it('refuses another repository or branch', () => {
    assert.equal(sameBranch(pr(), run({ head_repository: { full_name: 'other/strapi' } })), false);
    assert.equal(sameBranch(pr(), run({ head_branch: 'main' })), false);
  });

  it('refuses two deleted forks with the same branch name', () => {
    const deleted = pr({ head: { repo: null, ref: 'fix-bug' } });
    assert.equal(sameBranch(deleted, run({ head_repository: null })), false);
  });

  it('refuses missing branch names', () => {
    const noRef = pr({ head: { repo: { full_name: 'someone/strapi' }, ref: '' } });
    assert.equal(sameBranch(noRef, run({ head_branch: '' })), false);
  });
});

describe('readPrEvent', () => {
  it('returns the event of a valid run', async () => {
    const { args } = scriptArgs(run());
    assert.deepEqual(await readPrEvent(args, options), {
      action: 'labeled',
      prNumber: 42,
      baseRef: 'develop',
      authorLogin: 'someone',
      authorAssociation: 'NONE',
      labels: ['community'],
    });
  });

  it('throws on another event than workflow_run', async () => {
    const { args } = scriptArgs(run());
    args.context.eventName = 'schedule';
    await assert.rejects(readPrEvent(args, options), /Expected a workflow_run event/);
  });

  it('skips a run that did not succeed', async () => {
    const { args, notices } = scriptArgs(run({ conclusion: 'action_required' }));
    assert.equal(await readPrEvent(args, options), null);
    assert.match(notices[0], /action_required/);
  });

  it('skips an action or label the caller does not handle', async () => {
    let { args } = scriptArgs(run({ display_title: 'synchronize/ (PR #42)' }));
    assert.equal(await readPrEvent(args, options), null);
    ({ args } = scriptArgs(run({ display_title: 'labeled/needs-qa (PR #42)' })));
    assert.equal(await readPrEvent(args, options), null);
  });

  it('skips a PR that does not exist', async () => {
    const { args, notices } = scriptArgs(run(), { pr: null });
    assert.equal(await readPrEvent(args, options), null);
    assert.match(notices[0], /does not exist/);
  });

  it('skips a PR of another branch', async () => {
    const { args, notices } = scriptArgs(run({ head_branch: 'other' }));
    assert.equal(await readPrEvent(args, options), null);
    assert.match(notices[0], /another branch/);
  });

  it('skips a closed PR', async () => {
    const { args } = scriptArgs(run(), { pr: pr({ state: 'closed' }) });
    assert.equal(await readPrEvent(args, options), null);
  });

  it('skips a label that is no longer on the PR', async () => {
    const { args, notices } = scriptArgs(run(), { pr: pr({ labels: [] }) });
    assert.equal(await readPrEvent(args, options), null);
    assert.match(notices[0], /no longer has the label/);
  });

  describe('handled marker', () => {
    const events = [
      { event: 'labeled', label: { name: 'community' }, created_at: '2026-12-01T10:00:00Z' },
      { event: 'unlabeled', label: { name: 'community' }, created_at: '2026-12-02T10:00:00Z' },
      { event: 'labeled', label: { name: 'community' }, created_at: '2026-12-03T10:00:00Z' },
    ];

    it('skips an event that the bot handled after the label was last added', async () => {
      const comments = [
        { user: { login: BOT }, body: `Added to ${MARKER}`, updated_at: '2026-12-03T11:00:00Z' },
      ];
      const { args, notices } = scriptArgs(run(), { events, comments });
      assert.equal(await readPrEvent(args, options), null);
      assert.match(notices[0], /already handled/);
    });

    it('acts when the bot comment is older than the last label', async () => {
      const comments = [
        { user: { login: BOT }, body: `Added to ${MARKER}`, updated_at: '2026-12-01T11:00:00Z' },
      ];
      const { args } = scriptArgs(run(), { events, comments });
      assert.notEqual(await readPrEvent(args, options), null);
    });

    it('ignores the marker in a comment of another user', async () => {
      const comments = [
        { user: { login: 'someone' }, body: MARKER, updated_at: '2026-12-03T11:00:00Z' },
      ];
      const { args } = scriptArgs(run(), { events, comments });
      assert.notEqual(await readPrEvent(args, options), null);
    });
  });
});
