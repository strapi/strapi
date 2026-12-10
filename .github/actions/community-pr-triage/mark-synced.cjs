// Records that a PR was synced to the community triage board, in a comment of the bot.
// community-label.yml runs markSynced with actions/github-script after each `sync-pr`.
// Tests: .github/scripts/mark-synced.test.ts.
// Plain CommonJS, so that the step needs no install or build step.
//
// sync-pr comments only when it creates the Linear ticket. When a ticket already exists, it only
// updates it. Without this step, the catch-up and .github/actions/read-pr-event find no comment
// since the label was added, and they sync the PR again. So after each sync, this step edits the
// triage comment, which changes its update time, or posts one when there is none.

const BOT = 'github-actions[bot]';

/** Text that every triage comment of the bot contains. */
const MARKER = 'community triage board';

const SYNCED_PREFIX = '<!-- community-triage-synced:';

/**
 * Sets the hidden sync time at the end of a comment body, so that every edit changes the body.
 * The sync time is always the last part of the body, so everything from its prefix on is replaced.
 */
function withSyncedAt(body, time) {
  const index = body.indexOf(SYNCED_PREFIX);
  const text = (index === -1 ? body : body.slice(0, index)).trimEnd();
  return `${text}\n\n${SYNCED_PREFIX} ${time} -->`;
}

/**
 * Edits the latest triage comment of the bot on the PR, or posts one when there is none.
 *
 * @param {{ github: any, context: any, core: any }} args The arguments of actions/github-script.
 * @param {number} prNumber
 * @param {Date} [now]
 * @returns {Promise<'updated' | 'created'>}
 */
async function markSynced({ github, context, core }, prNumber, now = new Date()) {
  const { owner, repo } = context.repo;
  const time = now.toISOString();
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100,
  });
  const existing = comments.findLast(
    (comment) => comment.user?.login === BOT && comment.body?.includes(MARKER)
  );

  if (existing) {
    await github.rest.issues.updateComment({
      owner,
      repo,
      comment_id: existing.id,
      body: withSyncedAt(existing.body, time),
    });
    core.info(`PR #${prNumber}: marked the triage comment as synced at ${time}`);
    return 'updated';
  }

  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body: withSyncedAt(`This PR is on our ${MARKER}.`, time),
  });
  core.info(`PR #${prNumber}: posted a triage comment, synced at ${time}`);
  return 'created';
}

module.exports = { MARKER, withSyncedAt, markSynced };
