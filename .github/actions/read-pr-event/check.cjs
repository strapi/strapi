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
  return events.findLast((event) => event.event === 'labeled' && event.label?.name === label)
    ?.created_at;
}

/** Tells whether a comment of the bot contains the marker. */
function hasBotComment(comments, marker) {
  return comments.some((comment) => comment.user?.login === BOT && comment.body?.includes(marker));
}

/**
 * Checks the run against what the caller handles.
 * Returns the event from the run name, or a reason to skip it.
 */
function checkRun(run, { allowedActions, wantedLabel }) {
  if (run.event !== 'pull_request' || run.conclusion !== 'success') {
    return { skip: `run ${run.id} is a ${run.event} run with conclusion ${run.conclusion}` };
  }
  // A fork PR runs its own copy of pr-event.yml, so it can write anything in the run name: check
  // the PR before using it.
  const event = parseRunName(run.display_title);
  if (!event) return { skip: `the name of run ${run.id} does not describe an event` };
  if (!Number.isSafeInteger(event.number) || event.number <= 0) {
    return { skip: 'the event has no valid PR number' };
  }
  if (!allowedActions.includes(event.action)) {
    return { skip: `this workflow does not handle "${event.action}"` };
  }
  if (event.action === 'labeled' && event.label !== wantedLabel) {
    return { skip: `this workflow does not handle the label "${event.label}"` };
  }
  return { event };
}

/** Fetches the PR, or returns null when it does not exist. */
async function fetchPr(github, owner, repo, number) {
  try {
    const { data } = await github.rest.pulls.get({ owner, repo, pull_number: number });
    return data;
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

/** Returns a reason to skip the event of the PR, or null when the PR fits the event. */
function checkPr(pr, run, event, wantedLabel, core) {
  // The run name comes from the run of one branch. It may only act on the PR of that branch.
  if (!sameBranch(pr, run)) {
    core.warning(
      `Run ${run.id} (${run.head_repository?.full_name}:${run.head_branch}) recorded PR #${pr.number}, which comes from another branch`
    );
    return 'the event names a PR of another branch';
  }
  if (pr.state !== 'open') return `PR #${pr.number} is ${pr.state}`;
  if (event.action === 'labeled' && !pr.labels.some((label) => label.name === wantedLabel)) {
    return `PR #${pr.number} no longer has the label "${wantedLabel}"`;
  }
  return null;
}

/**
 * Returns the time the label was last added when the bot already handled it since then, or null.
 * A fork can name any of its runs `labeled/<label>`, and a run that waited for approval can finish
 * after a catch-up handled its event. So the caller acts only once per time the label is added.
 */
async function handledAt(github, owner, repo, prNumber, label, marker) {
  const events = await github.paginate(github.rest.issues.listEvents, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100,
  });
  const labeledAt = lastLabeledAt(events, label);
  if (!labeledAt) return null;
  // `since` filters on the time a comment was last updated, so an updated comment counts.
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: prNumber,
    since: labeledAt,
    per_page: 100,
  });
  return hasBotComment(comments, marker) ? labeledAt : null;
}

/**
 * Reads and checks the event of a `workflow_run` run of pr-event.yml.
 * Returns the checked event, or null after it logs why it skipped the event.
 *
 * @param {{ github: any, context: any, core: any }} args The arguments of actions/github-script.
 * @param {{ allowedActions: string[], wantedLabel: string, marker: string }} options
 */
async function readPrEvent({ github, context, core }, options) {
  const skip = (reason) => {
    core.notice(`Skipped: ${reason}`);
    return null;
  };

  const run = context.payload.workflow_run;
  if (context.eventName !== 'workflow_run' || !run) {
    throw new Error(`Expected a workflow_run event, got ${context.eventName}`);
  }
  const { event, skip: runReason } = checkRun(run, options);
  if (runReason) return skip(runReason);

  const { owner, repo } = context.repo;
  const { wantedLabel, marker } = options;
  const pr = await fetchPr(github, owner, repo, event.number);
  if (!pr) return skip(`PR #${event.number} does not exist`);

  const prReason = checkPr(pr, run, event, wantedLabel, core);
  if (prReason) return skip(prReason);

  if (event.action === 'labeled' && marker) {
    const labeledAt = await handledAt(github, owner, repo, pr.number, wantedLabel, marker);
    if (labeledAt) {
      return skip(
        `PR #${pr.number} was already handled after "${wantedLabel}" was added at ${labeledAt}`
      );
    }
  }

  return {
    action: event.action,
    prNumber: pr.number,
    baseRef: pr.base.ref,
    authorLogin: pr.user.login,
    authorAssociation: pr.author_association,
    labels: pr.labels.map((label) => label.name),
  };
}

module.exports = { parseRunName, sameBranch, lastLabeledAt, hasBotComment, readPrEvent };
