import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildBackToReviewComment,
  handBackToReview,
  lastAuthorActivityAt,
  planLifecycle,
  reviewersToNotify,
  turnStartedAt,
  type TimelineEvent,
} from './community-pr-lifecycle.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 18, 13, 53); // "waiting on author" added
const iso = (ms: number) => new Date(ms).toISOString();

const labeled = (name: string, at: number, login = 'maintainer'): TimelineEvent => ({
  event: 'labeled',
  label: { name },
  created_at: iso(at),
  actor: { login, type: login.endsWith('[bot]') ? 'Bot' : 'User' },
});
const committed = (at: number, parents = 1): TimelineEvent => ({
  event: 'committed',
  committer: { date: iso(at) },
  parents: Array.from({ length: parents }, (_, i) => ({ sha: `p${i}` })),
});
const commented = (login: string, at: number): TimelineEvent => ({
  event: 'commented',
  actor: { login },
  created_at: iso(at),
});
const reviewed = (login: string, at: number): TimelineEvent => ({
  event: 'reviewed',
  user: { login },
  submitted_at: iso(at),
});
const reviewRequested = (login: string, at: number): TimelineEvent => ({
  event: 'review_requested',
  actor: { login },
  created_at: iso(at),
});

const plan = (labels: string[], events: TimelineEvent[], now: number) =>
  planLifecycle({
    labels: ['community', ...labels],
    author: 'author',
    events,
    now,
    waitingOnAuthorDays: 14,
    staleDays: 30,
  });

describe('lastAuthorActivityAt', () => {
  const now = T0 + 20 * DAY;

  it('counts commits, author comments, reviews and review requests', () => {
    assert.equal(lastAuthorActivityAt([committed(T0 + DAY)], 'author', now), T0 + DAY);
    assert.equal(lastAuthorActivityAt([commented('author', T0 + DAY)], 'author', now), T0 + DAY);
    assert.equal(lastAuthorActivityAt([reviewed('author', T0 + DAY)], 'author', now), T0 + DAY);
    assert.equal(
      lastAuthorActivityAt([reviewRequested('author', T0 + DAY)], 'author', now),
      T0 + DAY
    );
  });

  it('ignores other people, merge commits and commit dates in the future', () => {
    const events = [
      commented('maintainer', T0 + DAY),
      reviewed('maintainer', T0 + DAY),
      committed(T0 + DAY, 2),
      committed(now + DAY),
    ];
    assert.equal(lastAuthorActivityAt(events, 'author', now), null);
  });

  it('returns the latest activity', () => {
    const events = [committed(T0 + 3 * DAY), commented('author', T0 + DAY)];
    assert.equal(lastAuthorActivityAt(events, 'author', now), T0 + 3 * DAY);
  });
});

describe('turnStartedAt', () => {
  it('uses the last "waiting on author" label, also once the PR is stale', () => {
    const events = [
      labeled('waiting on author', T0 - 30 * DAY),
      labeled('waiting on author', T0),
      labeled('stale', T0 + 15 * DAY, 'github-actions[bot]'),
    ];
    assert.equal(turnStartedAt(events), T0);
  });

  it('falls back to the stale label when it was added by hand', () => {
    assert.equal(turnStartedAt([labeled('stale', T0)]), T0);
  });
});

describe('planLifecycle', () => {
  // PR #26619: reviewed on Nov 18, author pushed on Nov 26, marked stale on Dec 3.
  it('does not mark a PR stale when the author pushed within the window', () => {
    const events = [labeled('waiting on author', T0), committed(T0 + 8 * DAY)];
    assert.deepEqual(plan(['waiting on author'], events, T0 + 15 * DAY), {
      type: 'author-responded',
      respondedAt: T0 + 8 * DAY,
    });
  });

  it('does not close a stale PR when the author pushed before it went stale', () => {
    const events = [
      labeled('waiting on author', T0),
      committed(T0 + 8 * DAY),
      labeled('stale', T0 + 15 * DAY, 'github-actions[bot]'),
    ];
    assert.equal(plan(['stale'], events, T0 + 46 * DAY).type, 'author-responded');
  });

  it('marks a PR stale after the window with no author activity', () => {
    const events = [
      labeled('waiting on author', T0),
      committed(T0 - DAY),
      commented('maintainer', T0 + 2 * DAY),
    ];
    assert.equal(plan(['waiting on author'], events, T0 + 13 * DAY).type, 'none');
    assert.equal(plan(['waiting on author'], events, T0 + 14 * DAY).type, 'mark-stale');
  });

  it('closes a stale PR after the stale window', () => {
    const events = [
      labeled('waiting on author', T0),
      labeled('stale', T0 + 14 * DAY, 'github-actions[bot]'),
    ];
    assert.equal(plan(['stale'], events, T0 + 43 * DAY).type, 'none');
    assert.equal(plan(['stale'], events, T0 + 44 * DAY).type, 'close');
  });

  it('does not count a merge of the base branch as a response', () => {
    const events = [labeled('waiting on author', T0), committed(T0 + 8 * DAY, 2)];
    assert.equal(plan(['waiting on author'], events, T0 + 15 * DAY).type, 'mark-stale');
  });

  it('starts a new turn when the label is added again after a response', () => {
    const events = [
      labeled('waiting on author', T0),
      committed(T0 + 8 * DAY),
      labeled('waiting on author', T0 + 10 * DAY),
    ];
    assert.equal(plan(['waiting on author'], events, T0 + 15 * DAY).type, 'none');
    assert.equal(plan(['waiting on author'], events, T0 + 24 * DAY).type, 'mark-stale');
  });

  it('ignores PRs without a lifecycle label', () => {
    assert.equal(plan([], [labeled('waiting on author', T0)], T0 + 50 * DAY).type, 'none');
  });
});

describe('reviewersToNotify', () => {
  it('notifies who added "waiting on author"', () => {
    const events = [reviewed('reviewer', T0), labeled('waiting on author', T0, 'maintainer')];
    assert.deepEqual(reviewersToNotify(events, 'author'), ['maintainer']);
  });

  it('falls back to the last human reviewer', () => {
    const events = [
      reviewed('reviewer', T0),
      reviewed('coderabbitai[bot]', T0 + DAY),
      reviewed('author', T0 + 2 * DAY),
      labeled('stale', T0, 'github-actions[bot]'),
    ];
    assert.deepEqual(reviewersToNotify(events, 'author'), ['reviewer']);
  });

  it('mentions them in the notice', () => {
    assert.match(buildBackToReviewComment(['maintainer']), /@maintainer, the author has responded/);
    assert.match(buildBackToReviewComment([]), /The author has responded/);
  });
});

describe('handBackToReview', () => {
  const fakeGithub = (onPR: string[]) => {
    const writes: string[] = [];
    const github = {
      rest: {
        issues: {
          removeLabel: async ({ name }: { name: string }) => {
            if (!onPR.includes(name)) throw Object.assign(new Error('Not Found'), { status: 404 });
            onPR.splice(onPR.indexOf(name), 1);
            writes.push(`remove ${name}`);
          },
          createComment: async ({ body }: { body: string }) => {
            writes.push(`comment ${body.split('\n').pop()}`);
          },
        },
      },
    };
    return { github: github as never, writes };
  };
  const run = (github: never, labels: string[]) =>
    handBackToReview({
      github,
      owner: 'strapi',
      repo: 'strapi',
      prNumber: 1,
      labels,
      reviewers: ['maintainer'],
      log: () => {},
    });

  it('removes the labels and posts one notice', async () => {
    const { github, writes } = fakeGithub(['community', 'stale']);
    assert.equal(await run(github, ['community', 'stale']), true);
    assert.deepEqual(writes, [
      'remove stale',
      'comment @maintainer, the author has responded to the review, so this PR is back in review.',
    ]);
  });

  it('does nothing when a concurrent run already removed the labels', async () => {
    const { github, writes } = fakeGithub(['community']);
    assert.equal(await run(github, ['community', 'waiting on author']), false);
    assert.deepEqual(writes, []);
  });
});
