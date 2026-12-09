// Checks the PR event that .github/workflows/pr-event.yml recorded in its run name.
// action.yml runs readPrEvent with actions/github-script. Tests: .github/scripts/read-pr-event.test.ts.
// Plain CommonJS, so that the action needs no install or build step.

const BOT = 'github-actions[bot]';

/**
 * Parses a run name of pr-event.yml: `<action>/<label> (PR #<number>)`.
 * Returns null when the name does not describe an event.
 */
function parseRunName(name) {
  const match = /^([a-z_]+)\/(.*) \(PR #(\d+)\)$/.exec(name ?? '');
  if (!match) return null;
  return { action: match[1], label: match[2], number: Number(match[3]) };
}

/**
 * Tells whether the PR comes from the branch of the run. A deleted fork has no repository, so both
 * names must be set: two missing names are not the same repository.
 */
function sameBranch(pr, run) {
  const prRepo = pr.head?.repo?.full_name;
  const runRepo = run.head_repository?.full_name;
  return Boolean(
    prRepo &&
    runRepo &&
    pr.head.ref &&
    run.head_branch &&
    prRepo === runRepo &&
    pr.head.ref === run.head_branch
  );
}

/** The time the label was last added to the PR, or undefined. */
function lastLabeledAt(events, label) {
  return events
    .filter((event) => event.event === 'labeled' && event.label?.name === label)
    .map((event) => event.created_at)
    .pop();
}

/** Tells whether a comment of the bot contains the marker. */
function hasBotComment(comments, marker) {
  return comments.some((comment) => comment.user?.login === BOT && comment.body?.includes(marker));
}

/**
 * Reads and checks the event of a `workflow_run` run of pr-event.yml.
 * Returns the checked event, or null after it logs why it skipped the event.
 *
 * @param {{ github: any, context: any, core: any }} args The arguments of actions/github-script.
 * @param {{ allowedActions: string[], wantedLabel: string, marker: string }} options
 */
async function readPrEvent({ github, context, core }, { allowedActions, wantedLabel, marker }) {
  const skip = (reason) => {
    core.notice(`Skipped: ${reason}`);
    return null;
  };

  const run = context.payload.workflow_run;
  if (context.eventName !== 'workflow_run' || !run) {
    throw new Error(`Expected a workflow_run event, got ${context.eventName}`);
  }
  if (run.event !== 'pull_request' || run.conclusion !== 'success') {
    return skip(`run ${run.id} is a ${run.event} run with conclusion ${run.conclusion}`);
  }

  // A fork PR runs its own copy of pr-event.yml, so it can write anything in the run name: check
  // the PR before using it.
  const event = parseRunName(run.display_title);
  if (!event) {
    return skip(`the name of run ${run.id} does not describe an event`);
  }
  if (!Number.isSafeInteger(event.number) || event.number <= 0) {
    return skip('the event has no valid PR number');
  }
  if (!allowedActions.includes(event.action)) {
    return skip(`this workflow does not handle "${event.action}"`);
  }
  if (event.action === 'labeled' && event.label !== wantedLabel) {
    return skip(`this workflow does not handle the label "${event.label}"`);
  }

  const { owner, repo } = context.repo;
  let pr;
  try {
    ({ data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: event.number }));
  } catch (error) {
    if (error.status === 404) return skip(`PR #${event.number} does not exist`);
    throw error;
  }

  // The run name comes from the run of one branch. It may only act on the PR of that branch.
  if (!sameBranch(pr, run)) {
    core.warning(
      `Run ${run.id} (${run.head_repository?.full_name}:${run.head_branch}) recorded PR #${pr.number}, which comes from another branch`
    );
    return skip('the event names a PR of another branch');
  }
  if (pr.state !== 'open') {
    return skip(`PR #${pr.number} is ${pr.state}`);
  }

  const labels = pr.labels.map((label) => label.name);
  if (event.action === 'labeled' && !labels.includes(wantedLabel)) {
    return skip(`PR #${pr.number} no longer has the label "${wantedLabel}"`);
  }

  // A fork can name any of its runs `labeled/<label>`, and a run that waited for approval can
  // finish after a catch-up handled its event. Act only once per time the label is added.
  if (event.action === 'labeled' && marker) {
    const events = await github.paginate(github.rest.issues.listEvents, {
      owner,
      repo,
      issue_number: pr.number,
      per_page: 100,
    });
    const labeledAt = lastLabeledAt(events, wantedLabel);
    if (labeledAt) {
      // `since` filters on the time a comment was last updated, so an updated comment counts.
      const comments = await github.paginate(github.rest.issues.listComments, {
        owner,
        repo,
        issue_number: pr.number,
        since: labeledAt,
        per_page: 100,
      });
      if (hasBotComment(comments, marker)) {
        return skip(
          `PR #${pr.number} was already handled after "${wantedLabel}" was added at ${labeledAt}`
        );
      }
    }
  }

  return {
    action: event.action,
    prNumber: pr.number,
    baseRef: pr.base.ref,
    authorLogin: pr.user.login,
    authorAssociation: pr.author_association,
    labels,
  };
}

module.exports = { parseRunName, sameBranch, lastLabeledAt, hasBotComment, readPrEvent };
