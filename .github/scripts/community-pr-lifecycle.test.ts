import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CATCH_UP_GRACE_MS,
  CATCH_UP_WINDOW_MS,
  WAITING_ON_AUTHOR_COMMENT,
  missedWaitingOnAuthor,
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
