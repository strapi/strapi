import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CATCH_UP_GRACE_MS,
  CATCH_UP_WINDOW_MS,
  WAITING_ON_AUTHOR_COMMENT,
  findMissedWaitingOnAuthor,
  missedWaitingOnAuthor,
  processLifecycle,
} from './community-pr-lifecycle.ts';

const NOW = Date.UTC(2026, 11, 9, 12);
const HOUR = 3_600_000;
const BOT = 'github-actions[bot]';

interface Comment {
  user: { login: string };
  body: string;
  updated_at: string;
}

/** A fake Octokit that returns the comments updated at or after `since`. */
const fakeGithub = (comments: Comment[]) =>
  ({
    rest: { issues: { listComments: async () => [] } },
    paginate: async (_fn: unknown, { since }: { since: string }) =>
      comments.filter((comment) => comment.updated_at >= since),
  }) as any;

const at = (time: number) => new Date(time).toISOString();

describe('missedWaitingOnAuthor', () => {
  const labeledAt = NOW - 3 * HOUR;

  it('reports an event in the window that has no templated comment', async () => {
    assert.equal(
      await missedWaitingOnAuthor(fakeGithub([]), 'strapi', 'strapi', 1, labeledAt, NOW),
      true
    );
  });

  it('leaves an event older than the window alone', async () => {
    const old = NOW - CATCH_UP_WINDOW_MS - HOUR;
    assert.equal(
      await missedWaitingOnAuthor(fakeGithub([]), 'strapi', 'strapi', 1, old, NOW),
      false
    );
  });

  it('leaves an event in the grace period to the workflow_run path', async () => {
    const recent = NOW - CATCH_UP_GRACE_MS + 60_000;
    assert.equal(
      await missedWaitingOnAuthor(fakeGithub([]), 'strapi', 'strapi', 1, recent, NOW),
      false
    );
  });

  it('does not report an event with a templated comment of the bot since the label', async () => {
    const comments = [
      {
        user: { login: BOT },
        body: `Thanks! ${WAITING_ON_AUTHOR_COMMENT}`,
        updated_at: at(labeledAt + HOUR),
      },
    ];
    assert.equal(
      await missedWaitingOnAuthor(fakeGithub(comments), 'strapi', 'strapi', 1, labeledAt, NOW),
      false
    );
  });

  it('reports an event when the templated comment is older than the label', async () => {
    const comments = [
      { user: { login: BOT }, body: WAITING_ON_AUTHOR_COMMENT, updated_at: at(labeledAt - HOUR) },
    ];
    assert.equal(
      await missedWaitingOnAuthor(fakeGithub(comments), 'strapi', 'strapi', 1, labeledAt, NOW),
      true
    );
  });

  it('ignores the templated text in a comment of another user', async () => {
    const comments = [
      {
        user: { login: 'someone' },
        body: WAITING_ON_AUTHOR_COMMENT,
        updated_at: at(labeledAt + HOUR),
      },
    ];
    assert.equal(
      await missedWaitingOnAuthor(fakeGithub(comments), 'strapi', 'strapi', 1, labeledAt, NOW),
      true
    );
  });
});

describe('processLifecycle and findMissedWaitingOnAuthor', () => {
  const DAY = 24 * HOUR;

  interface FakePR {
    number: number;
    labels: string[];
    labeledAt: Record<string, number>;
    /** When the PR was last updated. Defaults to its latest label. */
    updatedAt?: number;
    comments?: Comment[];
    /** Makes every comment posted on the PR fail, like a 5xx of the GitHub API. */
    failComments?: boolean;
  }

  /** Builds fake actions/github-script arguments over fake PRs, recording the calls that change them. */
  const fake = (prs: FakePR[]) => {
    const calls: string[] = [];
    const infos: string[] = [];
    const failures: string[] = [];
    const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
    const github = {
      rest: {
        pulls: {
          list: async () => [],
          update: async ({ pull_number }: any) => calls.push(`close #${pull_number}`),
        },
        issues: {
          listEvents: async ({ issue_number }: any) => ({
            data: Object.entries(byNumber.get(issue_number)!.labeledAt).map(([name, time]) => ({
              event: 'labeled',
              label: { name },
              created_at: new Date(time).toISOString(),
            })),
          }),
          listComments: async () => [],
          createComment: async ({ issue_number, body }: any) => {
            if (byNumber.get(issue_number)!.failComments) {
              throw Object.assign(new Error('Server Error'), { status: 502 });
            }
            calls.push(
              `comment #${issue_number}: ${body.includes(WAITING_ON_AUTHOR_COMMENT) ? 'waiting' : 'other'}`
            );
          },
          addLabels: async ({ issue_number, labels }: any) =>
            calls.push(`label #${issue_number}: ${labels.join()}`),
          removeLabel: async ({ issue_number, name }: any) =>
            calls.push(`unlabel #${issue_number}: ${name}`),
        },
      },
      paginate: async (fn: unknown, params: any) => {
        if (fn === github.rest.pulls.list) {
          return prs.map((pr) => ({
            number: pr.number,
            user: { login: 'someone' },
            labels: pr.labels.map((name) => ({ name })),
            updated_at: new Date(
              pr.updatedAt ?? Math.max(0, ...Object.values(pr.labeledAt))
            ).toISOString(),
          }));
        }
        return (byNumber.get(params.issue_number)!.comments ?? []).filter(
          (comment) => comment.updated_at >= params.since
        );
      },
    };
    const core = {
      info: (m: string) => infos.push(m),
      warning: () => {},
      error: (m: string) => failures.push(m),
      setFailed: (m: string) => failures.push(m),
    };
    const context = { repo: { owner: 'strapi', repo: 'strapi' } };
    return { args: { github, context, core } as any, calls, infos, failures };
  };

  /** Runs processLifecycle over fake PRs. */
  const run = async (prs: FakePR[], env: Record<string, string> = {}) => {
    const { args, calls, infos, failures } = fake(prs);
    const saved = { ...process.env };
    Object.assign(
      process.env,
      { WAITING_ON_AUTHOR_DAYS: '14', STALE_DAYS: '30', DRY_RUN: 'false' },
      env
    );
    delete process.env.LINEAR_API_KEY;
    try {
      await processLifecycle(args);
    } finally {
      process.env = saved;
    }
    return { calls, summary: infos.at(-1), failures };
  };

  const now = Date.now();

  it('closes a PR that has been stale long enough', async () => {
    const { calls, summary } = await run([
      { number: 1, labels: ['community', 'stale'], labeledAt: { stale: now - 31 * DAY } },
    ]);
    assert.deepEqual(calls, ['comment #1: other', 'close #1']);
    assert.match(summary!, /0 promoted to stale, 1 closed$/);
  });

  it('leaves a PR that has been stale for a short time', async () => {
    const { calls } = await run([
      {
        number: 1,
        labels: ['community', 'stale', 'waiting on author'],
        labeledAt: { stale: now - DAY, 'waiting on author': now - 20 * DAY },
      },
    ]);
    assert.deepEqual(calls, []);
  });

  it('marks a PR that has been waiting on its author long enough as stale', async () => {
    const { calls, summary } = await run([
      {
        number: 2,
        labels: ['community', 'waiting on author'],
        labeledAt: { 'waiting on author': now - 15 * DAY },
      },
    ]);
    assert.deepEqual(calls, [
      'unlabel #2: waiting on author',
      'label #2: stale',
      'comment #2: other',
    ]);
    assert.match(summary!, /1 promoted to stale, 0 closed$/);
  });

  it('leaves a recent "waiting on author" event to the catch-up', async () => {
    const { calls } = await run([
      {
        number: 3,
        labels: ['community', 'waiting on author'],
        labeledAt: { 'waiting on author': now - 3 * HOUR },
      },
    ]);
    assert.deepEqual(calls, []);
  });

  it('keeps going after a PR fails, then fails the run', async () => {
    const { calls, failures } = await run([
      {
        number: 1,
        labels: ['community', 'waiting on author'],
        labeledAt: { 'waiting on author': now - 15 * DAY },
        failComments: true,
      },
      { number: 2, labels: ['community', 'stale'], labeledAt: { stale: now - 31 * DAY } },
    ]);
    assert.ok(calls.includes('close #2'));
    assert.match(failures.at(-1)!, /PR #1/);
    assert.doesNotMatch(failures.at(-1)!, /PR #2/);
  });

  it('lists the community PRs whose "waiting on author" event was missed', async () => {
    const { args } = fake([
      {
        number: 3,
        labels: ['community', 'waiting on author'],
        labeledAt: { 'waiting on author': now - 3 * HOUR },
      },
      {
        number: 4,
        labels: ['community', 'waiting on author'],
        labeledAt: { 'waiting on author': now - 3 * HOUR },
        comments: [
          { user: { login: BOT }, body: WAITING_ON_AUTHOR_COMMENT, updated_at: at(now - 2 * HOUR) },
        ],
      },
      {
        number: 5,
        labels: ['waiting on author'],
        labeledAt: { 'waiting on author': now - 3 * HOUR },
      },
      {
        number: 6,
        labels: ['community', 'waiting on author'],
        labeledAt: { 'waiting on author': now - 10 * 60_000 },
      },
    ]);
    assert.deepEqual(await findMissedWaitingOnAuthor(args, now), [3]);
  });

  it('does not list the events of a PR not updated since the catch-up window opened', async () => {
    const { args } = fake([
      {
        number: 7,
        labels: ['community', 'waiting on author'],
        labeledAt: { 'waiting on author': now - 20 * DAY },
        updatedAt: now - 3 * DAY,
      },
    ]);
    const listed: number[] = [];
    const { listEvents } = args.github.rest.issues;
    args.github.rest.issues.listEvents = async (params: any) => {
      listed.push(params.issue_number);
      return listEvents(params);
    };
    assert.deepEqual(await findMissedWaitingOnAuthor(args, now), []);
    assert.deepEqual(listed, []);
  });

  it('does not close or mark PRs when a day threshold is not a positive integer', async () => {
    const { calls, failures } = await run(
      [
        { number: 1, labels: ['community', 'stale'], labeledAt: { stale: now - 31 * DAY } },
        {
          number: 2,
          labels: ['community', 'waiting on author'],
          labeledAt: { 'waiting on author': now - 15 * DAY },
        },
      ],
      { STALE_DAYS: 'invalid', WAITING_ON_AUTHOR_DAYS: '14' }
    );
    assert.deepEqual(calls, []);
    assert.match(failures.at(-1)!, /positive integers/);
  });

  it('uses the default day thresholds when the variables are blank', async () => {
    const { calls } = await run(
      [{ number: 1, labels: ['community', 'stale'], labeledAt: { stale: now - 31 * DAY } }],
      { STALE_DAYS: '', WAITING_ON_AUTHOR_DAYS: '  ' }
    );
    assert.deepEqual(calls, ['comment #1: other', 'close #1']);
  });

  it('changes nothing in a dry run, but counts what it would change', async () => {
    const { calls, summary } = await run(
      [
        { number: 1, labels: ['community', 'stale'], labeledAt: { stale: now - 31 * DAY } },
        {
          number: 2,
          labels: ['community', 'waiting on author'],
          labeledAt: { 'waiting on author': now - 15 * DAY },
        },
        { number: 4, labels: ['other'], labeledAt: {} },
      ],
      { DRY_RUN: 'true' }
    );
    assert.deepEqual(calls, []);
    assert.match(summary!, /1 promoted to stale, 1 closed \(dry run\)/);
  });
});
