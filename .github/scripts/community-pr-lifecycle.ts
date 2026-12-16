import type { getOctokit } from '@actions/github';
import type { Context } from '@actions/github/lib/context';
import type * as Core from '@actions/core';

type Octokit = ReturnType<typeof getOctokit>;

interface ScriptArgs {
  github: Octokit;
  context: Context;
  core: typeof Core;
}

interface LinearNode {
  id: string;
  title: string;
}

interface LinearResponse {
  data?: {
    issues?: { nodes: LinearNode[] };
    issueUpdate?: { success: boolean };
  };
  errors?: Array<{ message: string }>;
}

interface IssueEvent {
  event: string;
  label?: { name: string };
  created_at: string;
}

interface PR {
  number: number;
  labels: Array<{ name: string }>;
  user: { login: string };
  updated_at: string;
}

async function linearGQL(
  apiKey: string,
  query: string,
  variables: Record<string, string> = {}
): Promise<LinearResponse> {
  const res = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: apiKey },
    body: JSON.stringify({ query, variables }),
  });
  return res.json() as Promise<LinearResponse>;
}

async function findLinearTicket(
  apiKey: string,
  teamId: string,
  prNumber: number
): Promise<LinearNode | null> {
  const data = await linearGQL(
    apiKey,
    `query ($teamId: ID!, $title: String!) {
      issues(
        filter: { team: { id: { eq: $teamId } }, title: { startsWith: $title } }
        first: 1
      ) { nodes { id title } }
    }`,
    { teamId, title: `PR #${prNumber}:` }
  );
  return data.data?.issues?.nodes?.[0] ?? null;
}

async function updateLinearState(
  apiKey: string,
  issueId: string,
  stateId: string
): Promise<boolean> {
  const data = await linearGQL(
    apiKey,
    `mutation ($id: String!, $stateId: String!) {
      issueUpdate(id: $id, input: { stateId: $stateId }) { success }
    }`,
    { id: issueId, stateId }
  );
  return data.data?.issueUpdate?.success ?? false;
}

async function getLabelAddedAt(
  github: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  labelName: string
): Promise<number | null> {
  let page = 1;
  let lastTimestamp: number | null = null;

  while (true) {
    const { data } = await github.rest.issues.listEvents({
      owner,
      repo,
      issue_number: issueNumber,
      per_page: 100,
      page,
    });

    for (const event of data as IssueEvent[]) {
      if (event.event === 'labeled' && event.label?.name === labelName) {
        lastTimestamp = new Date(event.created_at).getTime();
      }
    }

    if (data.length < 100) break;
    page++;
  }

  return lastTimestamp;
}

// Identifies the templated comment that notifyWaitingOnAuthor posts.
export const WAITING_ON_AUTHOR_COMMENT =
  "We have left some feedback that we'd love for you to address.";

/**
 * Syncs the Linear ticket of a community PR to "Waiting on Author" and posts the templated comment.
 */
async function notifyWaitingOnAuthor(
  { github, context, core }: ScriptArgs,
  prNumber: number,
  login: string
): Promise<void> {
  const { owner, repo } = context.repo;
  const apiKey = process.env.LINEAR_API_KEY;
  const teamId = process.env.LINEAR_CMS_TEAM_ID;
  const waitingStateId = process.env.LINEAR_CMS_STATUS_WAITING_ON_AUTHOR;
  const waitingDays = process.env.WAITING_ON_AUTHOR_DAYS;
  const staleDays = process.env.STALE_DAYS;

  if (!apiKey || !teamId || !waitingStateId) {
    core.warning('Missing Linear config — skipping Linear sync');
  } else {
    const issue = await findLinearTicket(apiKey, teamId, prNumber);
    if (!issue) {
      core.warning(`No Linear ticket found in CMS team for PR #${prNumber}`);
    } else {
      core.info(`Found Linear ticket: ${issue.title}`);
      const ok = await updateLinearState(apiKey, issue.id, waitingStateId);
      if (ok) {
        core.info(`PR #${prNumber}: Linear → "Waiting on Author"`);
      } else {
        core.warning(`Linear update failed for PR #${prNumber}`);
      }
    }
  }

  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body:
      `> This is a templated message\n\n` +
      `Hello @${login},\n\n` +
      `Thank you for your contribution! ${WAITING_ON_AUTHOR_COMMENT}\n\n` +
      `Just so you're aware of the timeline:\n` +
      `- If there is no new activity within **${waitingDays} days**, this PR will be marked as **stale**\n` +
      `- Stale PRs are automatically closed after **${staleDays} more days**\n\n` +
      `Once you've pushed updates, feel free to re-request a review. We'd love to get this merged! 💜`,
  });
}

// The catch-up handles "waiting on author" events of this age only: older events were handled
// before it, and newer ones are left to the `workflow_run` path.
export const CATCH_UP_WINDOW_MS = 2 * 86_400_000;
export const CATCH_UP_GRACE_MS = 30 * 60_000;

/**
 * Tells whether the "waiting on author" event of a PR was missed: GitHub did not run pr-event.yml
 * for it (the PR has a merge conflict, or it comes from a fork and nobody approved the run), and
 * the bot posted no templated comment since the label.
 */
export async function missedWaitingOnAuthor(
  github: Octokit,
  owner: string,
  repo: string,
  prNumber: number,
  labeledAt: number,
  now: number
): Promise<boolean> {
  if (labeledAt < now - CATCH_UP_WINDOW_MS || labeledAt > now - CATCH_UP_GRACE_MS) return false;

  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: prNumber,
    since: new Date(labeledAt).toISOString(),
    per_page: 100,
  });
  return !comments.some(
    (comment) =>
      comment.user?.login === 'github-actions[bot]' &&
      comment.body?.includes(WAITING_ON_AUTHOR_COMMENT)
  );
}

/**
 * Runs hourly. Lists the open community PRs whose "waiting on author" event was missed, because
 * GitHub did not run pr-event.yml for it. The `notify` job of community-pr-lifecycle.yml then
 * handles each of them, one at a time per PR.
 */
export async function findMissedWaitingOnAuthor(
  { github, context, core }: ScriptArgs,
  now = Date.now()
): Promise<number[]> {
  const { owner, repo } = context.repo;
  const prs = (await github.paginate(github.rest.pulls.list, {
    owner,
    repo,
    state: 'open',
    per_page: 100,
  })) as PR[];

  const missed: number[] = [];
  for (const pr of prs) {
    const labelNames = pr.labels.map((label) => label.name);
    if (!labelNames.includes('community') || !labelNames.includes('waiting on author')) continue;
    // Adding a label updates the PR, so a PR not updated since the window opened has no event in
    // it: skip it without listing its events.
    if (Date.parse(pr.updated_at) < now - CATCH_UP_WINDOW_MS) continue;
    // One PR at a time, to stay under the GitHub rate limit.
    const labeledAt = await getLabelAddedAt(github, owner, repo, pr.number, 'waiting on author'); // NOSONAR: sequential on purpose
    if (!labeledAt) continue;
    if (!(await missedWaitingOnAuthor(github, owner, repo, pr.number, labeledAt, now))) continue;
    core.info(`PR #${pr.number}: its "waiting on author" event was missed`);
    missed.push(pr.number);
  }
  return missed;
}

/**
 * Syncs the Linear ticket to "Waiting on Author" and posts a comment, after the
 * "waiting on author" label was added to a PR.
 *
 * Reads the PR from PR_NUMBER, PR_AUTHOR and PR_LABELS (a JSON array of names), which
 * .github/actions/read-pr-event checks against the PR.
 */
export async function syncWaitingOnAuthor(args: ScriptArgs): Promise<void> {
  const prNumber = Number(process.env.PR_NUMBER);
  const login = process.env.PR_AUTHOR ?? '';
  const labels = JSON.parse(process.env.PR_LABELS || '[]') as string[];

  if (!Number.isSafeInteger(prNumber) || prNumber <= 0 || !login) {
    throw new Error('PR_NUMBER and PR_AUTHOR must be set');
  }

  if (!labels.includes('community')) {
    args.core.info('Not a community PR — skipping');
    return;
  }

  await notifyWaitingOnAuthor(args, prNumber, login);
}

interface LifecycleOptions {
  waitingOnAuthorDays: number;
  staleDays: number;
  isDryRun: boolean;
  now: number;
  linear: { apiKey?: string; teamId?: string; canceledStateId?: string };
}

type LifecycleOutcome = 'closed' | 'promoted' | null;

const DAY_MS = 86_400_000;

/**
 * A positive whole number of days. A blank variable uses the fallback, matching the workflow.
 * Anything else is rejected so a bad value cannot close or mark every community PR stale.
 */
const dayThreshold = (raw: string | undefined, fallback: number): number => {
  const source = raw === undefined || raw.trim() === '' ? String(fallback) : raw.trim();
  const value = Number(source);
  if (!Number.isSafeInteger(value) || value <= 0) return Number.NaN;
  return value;
};

/** Closes a PR that has been stale long enough, and cancels its Linear ticket. */
async function closeStalePR(
  args: ScriptArgs,
  pr: PR,
  options: LifecycleOptions
): Promise<LifecycleOutcome> {
  const { github, context, core } = args;
  const { owner, repo } = context.repo;
  const { staleDays, isDryRun, now, linear } = options;

  const labeledAt = await getLabelAddedAt(github, owner, repo, pr.number, 'stale');
  if (!labeledAt) return null;
  const daysStale = (now - labeledAt) / DAY_MS;
  core.info(`PR #${pr.number}: stale for ${Math.floor(daysStale)}d (threshold: ${staleDays}d)`);
  if (daysStale < staleDays) return null;
  if (isDryRun) return 'closed';

  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: pr.number,
    body:
      `> This is a templated message\n\n` +
      `Hello @${pr.user.login},\n\n` +
      `This PR has been stale for **${staleDays}+ days** with no new activity, so we are closing it to keep the backlog manageable.\n\n` +
      `If you'd like to continue working on it, please reopen the PR — we'd love to get it merged! 💜`,
  });
  await github.rest.pulls.update({ owner, repo, pull_number: pr.number, state: 'closed' });

  const { apiKey, teamId, canceledStateId } = linear;
  if (apiKey && teamId && canceledStateId) {
    const issue = await findLinearTicket(apiKey, teamId, pr.number);
    if (issue) {
      await updateLinearState(apiKey, issue.id, canceledStateId);
      core.info(`PR #${pr.number}: Linear → "Canceled"`);
    }
  }
  return 'closed';
}

/** Moves a PR that has been waiting on its author long enough to "stale". */
async function markStale(args: ScriptArgs, pr: PR, options: LifecycleOptions): Promise<void> {
  const { github, context } = args;
  const { owner, repo } = context.repo;
  const { waitingOnAuthorDays, staleDays } = options;

  try {
    await github.rest.issues.removeLabel({
      owner,
      repo,
      issue_number: pr.number,
      name: 'waiting on author',
    });
  } catch {
    // Label may have been removed concurrently — not fatal
  }
  await github.rest.issues.addLabels({ owner, repo, issue_number: pr.number, labels: ['stale'] });
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: pr.number,
    body:
      `> This is a templated message\n\n` +
      `Hello @${pr.user.login},\n\n` +
      `We haven't heard back from you in **${waitingOnAuthorDays}+ days**, so this PR has been marked as **stale**.\n\n` +
      `If you're still interested in getting this merged, please address the review feedback and push new commits. ` +
      `It will be automatically closed in **${staleDays} days** if there is no further activity.\n\n` +
      `Thank you for your contribution! 💜`,
  });
}

/** Moves a PR that is waiting on its author to "stale" when it waited long enough. */
async function processWaitingOnAuthor(
  args: ScriptArgs,
  pr: PR,
  options: LifecycleOptions
): Promise<LifecycleOutcome> {
  const { github, context, core } = args;
  const { owner, repo } = context.repo;
  const { waitingOnAuthorDays, isDryRun, now } = options;

  const labeledAt = await getLabelAddedAt(github, owner, repo, pr.number, 'waiting on author');
  if (!labeledAt) return null;
  const daysWaiting = (now - labeledAt) / DAY_MS;
  core.info(
    `PR #${pr.number}: waiting on author for ${Math.floor(daysWaiting)}d (threshold: ${waitingOnAuthorDays}d)`
  );

  if (daysWaiting < waitingOnAuthorDays) return null;
  if (!isDryRun) await markStale(args, pr, options);
  return 'promoted';
}

/** Advances the lifecycle of one community PR. */
async function processPR(
  args: ScriptArgs,
  pr: PR,
  options: LifecycleOptions
): Promise<LifecycleOutcome> {
  const labelNames = pr.labels.map((l) => l.name);
  if (labelNames.includes('stale')) {
    // A stale PR that is not closed yet stays as it is.
    return closeStalePR(args, pr, options);
  }
  if (labelNames.includes('waiting on author')) {
    return processWaitingOnAuthor(args, pr, options);
  }
  return null;
}

/**
 * Runs daily. Advances the lifecycle of community PRs:
 *   "waiting on author" (≥ WAITING_ON_AUTHOR_DAYS) → stale
 *   "stale"            (≥ STALE_DAYS)              → closed + Linear canceled
 * A PR that fails does not stop the others: the run fails at the end and names it.
 */
export async function processLifecycle(args: ScriptArgs): Promise<void> {
  const { github, context, core } = args;
  const waitingOnAuthorDays = dayThreshold(process.env.WAITING_ON_AUTHOR_DAYS, 14);
  const staleDays = dayThreshold(process.env.STALE_DAYS, 30);
  if (!Number.isSafeInteger(waitingOnAuthorDays) || !Number.isSafeInteger(staleDays)) {
    core.setFailed(
      'WAITING_ON_AUTHOR_DAYS and STALE_DAYS must be positive integers (defaults: 14 and 30)'
    );
    return;
  }

  const options: LifecycleOptions = {
    waitingOnAuthorDays,
    staleDays,
    isDryRun: process.env.DRY_RUN === 'true',
    now: Date.now(),
    linear: {
      apiKey: process.env.LINEAR_API_KEY,
      teamId: process.env.LINEAR_CMS_TEAM_ID,
      canceledStateId: process.env.LINEAR_CMS_STATUS_CANCELED,
    },
  };
  const { owner, repo } = context.repo;

  if (options.isDryRun) core.info('[DRY RUN] No changes will be made');

  const allPRs = await github.paginate(github.rest.pulls.list, {
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });

  const communityPRs = (allPRs as PR[]).filter((pr) =>
    pr.labels.some((l) => l.name === 'community')
  );
  core.info(`Found ${communityPRs.length} open community PRs`);

  const counts = { closed: 0, promoted: 0 };
  const failed: number[] = [];
  // One PR at a time, to stay under the GitHub and Linear rate limits.
  for (const pr of communityPRs) {
    try {
      const outcome = await processPR(args, pr, options); // NOSONAR: sequential on purpose
      if (outcome) counts[outcome]++;
    } catch (error) {
      failed.push(pr.number);
      core.error(`PR #${pr.number}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  core.info(
    `Done: ${counts.promoted} promoted to stale, ${counts.closed} closed${options.isDryRun ? ' (dry run)' : ''}`
  );
  if (failed.length > 0) {
    core.setFailed(`The lifecycle failed for ${failed.map((n) => `PR #${n}`).join(', ')}`);
  }
}
