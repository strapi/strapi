// The other tests of this file moved to tests-next/ui/tests/content-releases. This one stays: it
// waits for the scheduler to run a release, and the ui suite can't run it without waiting on real
// time.
import { describeOnCondition } from '../../../utils/shared';
import { sharedSetup } from '../../../utils/setup';
import { testWithPageObjects as test, expect } from './fixtures';
import { createReleaseOfMatches, waitForScheduledRun } from './release-api';

const edition = process.env.STRAPI_DISABLE_EE === 'true' ? 'CE' : 'EE';

const READY_MATCH = { kit_man: 'Will Kitman', opponent: 'West Ham' };
// Publishing a match requires its opponent
const NOT_READY_MATCHES = [{ kit_man: 'Nathan Shelley' }, { kit_man: 'Roy Kent' }];

// The browser's zone, set by `timezoneId` in the Playwright config
const BROWSER_TIMEZONE = 'Europe/Paris';

/**
 * The absolute date and time of the schedule column, as the list formats it in the given zone
 */
const formatScheduleTime = (date: Date, timeZone: string) =>
  `${date.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone })} • ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hourCycle: 'h23', timeZone })}`;

describeOnCondition(edition === 'EE')('Releases page', () => {
  test.beforeEach(async ({ page }) => {
    await sharedSetup('history-spec', page, {
      login: true,
      importData: 'with-admin',
      resetAlways: true, // NOTE: this makes tests extremely slow, but it's necessary to ensure isolation between tests
    });
  });

  test('a scheduled release that could not go out shows as failed', async ({ page, releases }) => {
    // Due seconds after it's set up, with entries that can't be published: nothing goes out then
    const releaseId = await createReleaseOfMatches(page, {
      name: 'Away game',
      releaseCondition: 'all_or_nothing',
      matches: [READY_MATCH, ...NOT_READY_MATCHES],
      schedule: { scheduledAt: () => new Date(Date.now() + 5_000), timezone: BROWSER_TIMEZONE },
    });
    const ranAt = await waitForScheduledRun(page, releaseId);

    await releases.goto();

    const row = releases.row('Away game');
    await expect(row).toContainText('Failed');
    await expect(row).toContainText('All required');
    await expect(row).toContainText(/3\s+entries/);
    await expect(row).toContainText(formatScheduleTime(ranAt, BROWSER_TIMEZONE));
    await expect(row).not.toContainText(/of\s+\d+\s+ready/);
  });
});
