import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import markSyncedModule from '../actions/community-pr-triage/mark-synced.cjs';
import readPrEventModule from '../actions/read-pr-event/check.cjs';

const { MARKER, withSyncedAt, markSynced } = markSyncedModule;
const { hasBotComment } = readPrEventModule;

const BOT = 'github-actions[bot]';
const NOW = new Date('2026-12-09T12:00:00Z');

interface Comment {
  id: number;
  user: { login: string };
  body: string;
}

/** Fake actions/github-script arguments that record the comments created and updated. */
const scriptArgs = (comments: Comment[]) => {
  const created: string[] = [];
  const updated: Array<{ id: number; body: string }> = [];
  const github = {
    rest: {
      issues: {
        listComments: async () => comments,
        createComment: async ({ body }: { body: string }) => created.push(body),
        updateComment: async ({ comment_id, body }: { comment_id: number; body: string }) =>
          updated.push({ id: comment_id, body }),
      },
    },
    paginate: async (fn: () => Promise<Comment[]>) => fn(),
  };
  const core = { info: () => {} };
  const context = { repo: { owner: 'strapi', repo: 'strapi' } };
  return { args: { github, core, context }, created, updated };
};

describe('withSyncedAt', () => {
  it('appends the sync time', () => {
    assert.equal(withSyncedAt('Hello', 't1'), 'Hello\n\n<!-- community-triage-synced: t1 -->');
  });

  it('replaces an earlier sync time', () => {
    assert.equal(
      withSyncedAt(withSyncedAt('Hello', 't1'), 't2'),
      'Hello\n\n<!-- community-triage-synced: t2 -->'
    );
  });
});

describe('markSynced', () => {
  it('edits the triage comment that sync-pr posted when it created the ticket', async () => {
    const body = 'This PR has been added to our community triage board as **CPR-1**.';
    const { args, created, updated } = scriptArgs([
      { id: 1, user: { login: BOT }, body },
      { id: 2, user: { login: 'someone' }, body: MARKER },
    ]);
    assert.equal(await markSynced(args, 42, NOW), 'updated');
    assert.deepEqual(created, []);
    assert.deepEqual(updated, [{ id: 1, body: withSyncedAt(body, NOW.toISOString()) }]);
  });

  it('edits the latest triage comment of the bot', async () => {
    const { args, updated } = scriptArgs([
      { id: 1, user: { login: BOT }, body: `Old ${MARKER}` },
      { id: 3, user: { login: BOT }, body: `New ${MARKER}` },
    ]);
    await markSynced(args, 42, NOW);
    assert.equal(updated[0].id, 3);
  });

  it('posts a triage comment when the ticket existed without one', async () => {
    const { args, created, updated } = scriptArgs([
      { id: 2, user: { login: 'someone' }, body: `Is this on the ${MARKER}?` },
    ]);
    assert.equal(await markSynced(args, 42, NOW), 'created');
    assert.deepEqual(updated, []);
    assert.equal(created.length, 1);
    // The catch-up and read-pr-event find the new comment with the marker.
    assert.equal(hasBotComment([{ user: { login: BOT }, body: created[0] }], MARKER), true);
  });
});
