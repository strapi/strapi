import type { Server } from './app/server';
import { TestDataError } from './data';

/** What a scheduled run of a release did. A failed run is an outcome, not an error. */
export type ScheduledRunOutcome =
  | { outcome: 'released' }
  | { outcome: 'failed'; error: { name: string; message: string; details?: unknown } };

/**
 * Runs now the job the scheduler armed for a release (Content Releases, EE), as its cron would
 * at the release's date: the same task, so the run has `trigger: 'scheduled'` and the
 * scheduler's system context. The job is then cancelled. Through the test plugin
 * (`POST /api/tests/content-releases/run-scheduled`, test-plugin/lib/scheduled-release.js).
 *
 * Schedule the release first, at any date in the future: no test waits for the real date.
 * Throws a `TestDataError` when the release has no armed job (not scheduled, or already run).
 *
 * ```ts
 * const { outcome } = await runScheduledRelease(server, releaseId);
 * ```
 */
export const runScheduledRelease = async (
  server: Server,
  releaseId: number
): Promise<ScheduledRunOutcome> => {
  const route = '/api/tests/content-releases/run-scheduled';
  const res = await fetch(`${server.url}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ releaseId }),
  });
  const text = await res.text();
  let parsed: {
    result?: ScheduledRunOutcome;
    error?: { name: string; message: string; details?: unknown };
  };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`POST ${route} answered ${res.status}: ${text}`);
  }
  if (!res.ok || parsed.error || !parsed.result) {
    const { name = 'Error', message = text, details } = parsed.error ?? {};
    throw new TestDataError(name, `release ${releaseId}: ${message}`, details);
  }
  return parsed.result;
};
