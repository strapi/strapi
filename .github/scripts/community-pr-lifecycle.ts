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

interface PR {
  number: number;
  labels: Array<{ name: string }>;
  user: { login: string };
}

/**
 * The subset of a timeline event (`GET /repos/{owner}/{repo}/issues/{n}/timeline`) the
 * lifecycle reads. Shapes differ per event type, so every field is optional.
 */
export interface TimelineEvent {
  event?: string;
  created_at?: string;
  submitted_at?: string;
  actor?: { login: string; type?: string } | null;
  user?: { login: string; type?: string } | null;
  label?: { name: string };
  committer?: { date?: string };
  parents?: Array<{ sha: string }>;
}

export const COMMUNITY_LABEL = 'community';
export const WAITING_LABEL = 'waiting on author';
export const STALE_LABEL = 'stale';

const DAY_MS = 86_400_000;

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

/** Moves the PR's CMS Linear ticket to `stateId`, if the config is there. Never throws. */
async function syncLinear(
  prNumber: number,
  stateId: string | undefined,
  stateName: string,
  log: (message: string) => void
): Promise<void> {
  const apiKey = process.env.LINEAR_API_KEY;
  const teamId = process.env.LINEAR_CMS_TEAM_ID;
  if (!apiKey || !teamId || !stateId) {
    log(`PR #${prNumber}: missing Linear config, Linear not synced`);
    return;
  }
  try {
    const issue = await findLinearTicket(apiKey, teamId, prNumber);
    if (!issue) {
      log(`PR #${prNumber}: no Linear ticket found in the CMS team`);
      return;
    }
    const ok = await updateLinearState(apiKey, issue.id, stateId);
    log(`PR #${prNumber}: Linear → "${stateName}"${ok ? '' : ' failed'}`);
  } catch (error) {
    log(`PR #${prNumber}: Linear sync failed: ${(error as Error).message}`);
  }
}

const isBot = (user: { login: string; type?: string } | null | undefined) =>
  !user || user.type === 'Bot' || user.login.endsWith('[bot]');

const time = (iso: string | undefined) => (iso ? new Date(iso).getTime() : NaN);

/** When `labelName` was last added to the PR, or null if it never was. */
export function lastLabeledAt(events: TimelineEvent[], labelName: string): number | null {
  let last: number | null = null;
  for (const e of events) {
    if (e.event !== 'labeled' || e.label?.name !== labelName) continue;
    const at = time(e.created_at);
    if (Number.isFinite(at) && (last === null || at > last)) last = at;
  }
  return last;
}

/** The human who last added `labelName`, if any. */
export function lastLabeler(events: TimelineEvent[], labelName: string): string | null {
  let last: { at: number; login: string } | null = null;
  for (const e of events) {
    if (e.event !== 'labeled' || e.label?.name !== labelName || isBot(e.actor)) continue;
    const at = time(e.created_at);
    if (Number.isFinite(at) && (!last || at >= last.at)) last = { at, login: e.actor!.login };
  }
  return last?.login ?? null;
}

/**
 * When the author's turn started: the last time `waiting on author` was added. A PR goes
 * from `waiting on author` to `stale` without a new review, so author activity at any point
 * after the review counts, also once the PR is stale. Falls back to the `stale` label for
 * PRs labeled `stale` by hand.
 */
export function turnStartedAt(events: TimelineEvent[]): number | null {
  return lastLabeledAt(events, WAITING_LABEL) ?? lastLabeledAt(events, STALE_LABEL);
}

/**
 * The latest time the PR author did something on the PR, or null. Counts:
 * - a commit pushed to the branch (by its committer date; merge commits, such as
 *   "Update branch" or merging the base branch, are not a response to a review, and dates in
 *   the future are ignored so a forged date can't keep a PR open)
 * - a force-push by the author
 * - a comment, a review (this includes replies in review threads) or a review request by
 *   the author
 */
export function lastAuthorActivityAt(
  events: TimelineEvent[],
  author: string,
  now: number
): number | null {
  let last: number | null = null;
  const consider = (at: number) => {
    if (Number.isFinite(at) && at <= now && (last === null || at > last)) last = at;
  };

  for (const e of events) {
    switch (e.event) {
      case 'committed':
        if ((e.parents?.length ?? 1) <= 1) consider(time(e.committer?.date));
        break;
      case 'head_ref_force_pushed':
      case 'commented':
      case 'review_requested':
        if (e.actor?.login === author) consider(time(e.created_at));
        break;
      case 'reviewed':
        if (e.user?.login === author) consider(time(e.submitted_at));
        break;
    }
  }
  return last;
}

export type LifecycleAction =
  | { type: 'none' }
  | { type: 'author-responded'; respondedAt: number }
  | { type: 'mark-stale'; days: number }
  | { type: 'close'; days: number };

/** Decides what the daily run does with one community PR. Pure. */
export function planLifecycle(args: {
  labels: string[];
  author: string;
  events: TimelineEvent[];
  now: number;
  waitingOnAuthorDays: number;
  staleDays: number;
}): LifecycleAction {
  const { labels, author, events, now, waitingOnAuthorDays, staleDays } = args;
  const isStale = labels.includes(STALE_LABEL);
  const isWaiting = labels.includes(WAITING_LABEL);
  if (!isStale && !isWaiting) return { type: 'none' };

  const startedAt = turnStartedAt(events);
  if (startedAt === null) return { type: 'none' };

  const respondedAt = lastAuthorActivityAt(events, author, now);
  if (respondedAt !== null && respondedAt > startedAt) {
    return { type: 'author-responded', respondedAt };
  }

  if (isStale) {
    const staleAt = lastLabeledAt(events, STALE_LABEL);
    if (staleAt === null) return { type: 'none' };
    const days = (now - staleAt) / DAY_MS;
    return days >= staleDays ? { type: 'close', days } : { type: 'none' };
  }

  const days = (now - startedAt) / DAY_MS;
  return days >= waitingOnAuthorDays ? { type: 'mark-stale', days } : { type: 'none' };
}

/** Who to tell that the PR is back in review: whoever handed it to the author. */
export function reviewersToNotify(events: TimelineEvent[], author: string): string[] {
  const labeler = lastLabeler(events, WAITING_LABEL) ?? lastLabeler(events, STALE_LABEL);
  if (labeler && labeler !== author) return [labeler];

  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.event === 'reviewed' && !isBot(e.user) && e.user!.login !== author) {
      return [e.user!.login];
    }
  }
  return [];
}

export function buildWaitingComment(login: string, waitingDays: number, staleDays: number) {
  return (
    `> This is a templated message\n\n` +
    `Hello @${login},\n\n` +
    `Thank you for your contribution! We have left some feedback that we'd love for you to address.\n\n` +
    `Just so you're aware of the timeline:\n` +
    `- If we don't hear from you within **${waitingDays} days**, this PR will be marked as **stale**\n` +
    `- Stale PRs are automatically closed after **${staleDays} more days**\n\n` +
    `Pushing commits, replying to the review or re-requesting a review sends the PR back to us for review ` +
    `and stops the timer. We'd love to get this merged! 💜`
  );
}

export function buildStaleComment(login: string, waitingDays: number, staleDays: number) {
  return (
    `> This is a templated message\n\n` +
    `Hello @${login},\n\n` +
    `We haven't heard back from you in **${waitingDays}+ days**, so this PR has been marked as **stale**.\n\n` +
    `If you're still interested in getting this merged, please address the review feedback and push new commits, ` +
    `or reply to the review. It will be automatically closed in **${staleDays} days** if there is no further activity.\n\n` +
    `Thank you for your contribution! 💜`
  );
}

export function buildBackToReviewComment(reviewers: string[]) {
  const who = reviewers.length ? `${reviewers.map((r) => `@${r}`).join(', ')}, the` : 'The';
  return (
    `> This is a templated message\n\n` +
    `${who} author has responded to the review, so this PR is back in review.`
  );
}

/**
 * Removes the lifecycle labels, moves the Linear ticket to "Ready to Review" and tells the
 * reviewer. Does nothing if neither label was still on the PR (someone, or a concurrent run,
 * already did it), so each author turn gets one notice at most.
 */
export async function handBackToReview(args: {
  github: Octokit;
  owner: string;
  repo: string;
  prNumber: number;
  labels: string[];
  reviewers: string[];
  log: (message: string) => void;
}): Promise<boolean> {
  const { github, owner, repo, prNumber, labels, reviewers, log } = args;

  let removed = false;
  for (const name of [WAITING_LABEL, STALE_LABEL]) {
    if (!labels.includes(name)) continue;
    try {
      await github.rest.issues.removeLabel({ owner, repo, issue_number: prNumber, name });
      removed = true;
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
    }
  }
  if (!removed) {
    log(`PR #${prNumber}: lifecycle labels already removed, nothing to do`);
    return false;
  }

  log(`PR #${prNumber}: author responded, back in review`);
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body: buildBackToReviewComment(reviewers),
  });
  await syncLinear(prNumber, process.env.LINEAR_CMS_STATUS_READY_TO_REVIEW, 'Ready to Review', log);
  return true;
}

async function listTimeline(github: Octokit, owner: string, repo: string, prNumber: number) {
  return (await github.paginate(github.rest.issues.listEventsForTimeline, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100,
  })) as TimelineEvent[];
}

/**
 * Triggered when "waiting on author" label is added to a PR.
 * Syncs the Linear ticket to "Waiting on Author" and posts a comment.
 */
export async function syncWaitingOnAuthor({ github, context, core }: ScriptArgs): Promise<void> {
  const pr = context.payload.pull_request as PR;
  const labels = pr.labels.map((l) => l.name);
  const { owner, repo } = context.repo;
  const waitingDays = parseInt(process.env.WAITING_ON_AUTHOR_DAYS ?? '14', 10);
  const staleDays = parseInt(process.env.STALE_DAYS ?? '30', 10);

  if (!labels.includes(COMMUNITY_LABEL)) {
    core.info('Not a community PR — skipping');
    return;
  }

  await syncLinear(
    pr.number,
    process.env.LINEAR_CMS_STATUS_WAITING_ON_AUTHOR,
    'Waiting on Author',
    (m) => core.info(m)
  );

  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: pr.number,
    body: buildWaitingComment(pr.user.login, waitingDays, staleDays),
  });
}

/**
 * Triggered by author activity: a push (`synchronize`), a review request, or a comment on
 * the PR. The workflow only runs this job when the actor is the PR author and the PR has a
 * lifecycle label; this checks again, since the payload is the source of truth here.
 */
export async function onAuthorActivity({ github, context, core }: ScriptArgs): Promise<void> {
  const { owner, repo } = context.repo;
  const payload = context.payload;
  const pr = (payload.pull_request ?? payload.issue) as PR & { pull_request?: unknown };
  const sender = payload.sender?.login as string | undefined;

  if (!pr || (context.eventName === 'issue_comment' && !payload.issue?.pull_request)) {
    core.info('Not a pull request — skipping');
    return;
  }
  const labels = pr.labels.map((l) => l.name);
  if (!labels.includes(COMMUNITY_LABEL)) {
    core.info('Not a community PR — skipping');
    return;
  }
  if (!labels.includes(WAITING_LABEL) && !labels.includes(STALE_LABEL)) {
    core.info('Not waiting on the author — skipping');
    return;
  }
  if (!sender || sender !== pr.user.login) {
    core.info(`Activity by ${sender ?? 'unknown'}, not the PR author — skipping`);
    return;
  }

  // Merging the base branch into the PR is not a response to the review.
  if (context.eventName === 'pull_request_target' && payload.action === 'synchronize') {
    const { data: commit } = await github.rest.repos.getCommit({
      owner,
      repo,
      ref: payload.after as string,
    });
    if (commit.parents.length > 1) {
      core.info(`PR #${pr.number}: the push is a merge commit — skipping`);
      return;
    }
  }

  const events = await listTimeline(github, owner, repo, pr.number);
  await handBackToReview({
    github,
    owner,
    repo,
    prNumber: pr.number,
    labels,
    reviewers: reviewersToNotify(events, pr.user.login),
    log: (m) => core.info(m),
  });
}

/**
 * Runs on a daily schedule. Advances the lifecycle of community PRs:
 *   author active since the review    → labels removed, back in review
 *   "waiting on author" (≥ WAITING_ON_AUTHOR_DAYS) → stale
 *   "stale"            (≥ STALE_DAYS)              → closed + Linear canceled
 *
 * The event-driven job hands PRs back to review as soon as the author acts; this run catches
 * what it can't see (inline review replies, missed events) within a day.
 */
export async function processLifecycle({ github, context, core }: ScriptArgs): Promise<void> {
  const waitingOnAuthorDays = parseInt(process.env.WAITING_ON_AUTHOR_DAYS ?? '14', 10);
  const staleDays = parseInt(process.env.STALE_DAYS ?? '30', 10);
  const isDryRun = process.env.DRY_RUN === 'true';
  const { owner, repo } = context.repo;
  const now = Date.now();
  const log = (m: string) => core.info(m);

  if (isDryRun) core.info('[DRY RUN] No changes will be made');

  const allPRs = (await github.paginate(github.rest.pulls.list, {
    owner,
    repo,
    state: 'open',
    per_page: 100,
  })) as PR[];

  const prs = allPRs.filter((pr) => {
    const names = pr.labels.map((l) => l.name);
    return (
      names.includes(COMMUNITY_LABEL) &&
      (names.includes(WAITING_LABEL) || names.includes(STALE_LABEL))
    );
  });
  core.info(`Found ${prs.length} open community PRs waiting on their author`);

  const counts = { responded: 0, promoted: 0, closed: 0 };
  const failed: number[] = [];

  for (const pr of prs) {
    const labels = pr.labels.map((l) => l.name);
    try {
      const events = await listTimeline(github, owner, repo, pr.number);
      const action = planLifecycle({
        labels,
        author: pr.user.login,
        events,
        now,
        waitingOnAuthorDays,
        staleDays,
      });

      switch (action.type) {
        case 'none':
          break;

        case 'author-responded':
          core.info(
            `PR #${pr.number}: author active on ${new Date(action.respondedAt).toISOString()} → back in review`
          );
          if (!isDryRun) {
            await handBackToReview({
              github,
              owner,
              repo,
              prNumber: pr.number,
              labels,
              reviewers: reviewersToNotify(events, pr.user.login),
              log,
            });
          }
          counts.responded++;
          break;

        case 'mark-stale':
          core.info(`PR #${pr.number}: waiting on author for ${Math.floor(action.days)}d → stale`);
          if (!isDryRun) {
            try {
              await github.rest.issues.removeLabel({
                owner,
                repo,
                issue_number: pr.number,
                name: WAITING_LABEL,
              });
            } catch {
              // Label may have been removed concurrently — not fatal
            }
            await github.rest.issues.addLabels({
              owner,
              repo,
              issue_number: pr.number,
              labels: [STALE_LABEL],
            });
            await github.rest.issues.createComment({
              owner,
              repo,
              issue_number: pr.number,
              body: buildStaleComment(pr.user.login, waitingOnAuthorDays, staleDays),
            });
          }
          counts.promoted++;
          break;

        case 'close':
          core.info(`PR #${pr.number}: stale for ${Math.floor(action.days)}d → close`);
          if (!isDryRun) {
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
            await github.rest.pulls.update({
              owner,
              repo,
              pull_number: pr.number,
              state: 'closed',
            });
            await syncLinear(pr.number, process.env.LINEAR_CMS_STATUS_CANCELED, 'Canceled', log);
          }
          counts.closed++;
          break;
      }
    } catch (error) {
      core.warning(`PR #${pr.number}: ${(error as Error).message}`);
      failed.push(pr.number);
    }
  }

  core.info(
    `Done: ${counts.responded} back in review, ${counts.promoted} promoted to stale, ` +
      `${counts.closed} closed${isDryRun ? ' (dry run)' : ''}`
  );
  if (failed.length) core.setFailed(`Failed PRs: ${failed.map((n) => `#${n}`).join(', ')}`);
}
