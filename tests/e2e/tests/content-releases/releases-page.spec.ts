// The other tests of this file moved to tests-next/ui/tests/content-releases. These two stay: one
// waits for the scheduler to run a release (the ui suite can't run it without waiting on real
// time), the other saves a content type in the Content-Type Builder and waits for the restart.
// The Content-Type Builder migration will move them.
import {
  clickAndWait,
  describeOnCondition,
  findAndClose,
  navToHeader,
} from '../../../utils/shared';
import { waitForRestart } from '../../../utils/restart';
import { resetFiles } from '../../../utils/file-reset';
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
      resetFiles: true,
      importData: 'with-admin',
      resetAlways: true, // NOTE: this makes tests extremely slow, but it's necessary to ensure isolation between tests
    });
  });

  test.afterAll(async () => {
    await resetFiles();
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

  test('Should not show "add to release" bulk action for content types without draft & publish enabled', async ({
    page,
  }) => {
    // Publish articles, otherwise they'll be deleted when we disable draft & publish
    await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
    await clickAndWait(page, page.getByRole('link', { name: 'Article' }));
    await page.getByRole('checkbox', { name: 'Select all entries' }).check();
    await clickAndWait(page, page.getByRole('button', { name: 'Publish' }));
    await page.getByRole('button', { name: 'Publish' }).click();
    const publishConfirmationDialog = page.getByRole('alertdialog', { name: 'Confirmation' });
    await expect(publishConfirmationDialog).toBeVisible();
    await publishConfirmationDialog.getByRole('button', { name: 'Publish' }).click();

    await findAndClose(page, 'Published document');

    // Disable draft & publish for the Article content type
    await navToHeader(page, ['Content-Type Builder', 'Article'], 'Article');
    await clickAndWait(page, page.getByRole('button', { name: 'Edit', exact: true }));
    await clickAndWait(page, page.getByRole('tab', { name: /advanced settings/i }));
    await page.getByLabel('Draft & publish').click();
    const ctbConfirmationDialog = page.getByRole('alertdialog', { name: 'Confirmation' });
    await expect(ctbConfirmationDialog).toBeVisible();
    await ctbConfirmationDialog.getByRole('button', { name: /disable/i }).click();
    await clickAndWait(page, page.getByRole('button', { name: 'Finish' }));

    await page.getByRole('button', { name: 'Save' }).click();
    await waitForRestart(page);

    // Go to the content manager and bulk select articles to make sure the "add to release" does not show up
    await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
    await clickAndWait(page, page.getByRole('link', { name: 'Article' }));
    await expect(page.getByRole('heading', { name: 'Article' })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Select all entries' }).check();
    // The bulk actions must be rendered, otherwise the check below passes on an empty bar
    await expect(page.getByRole('button', { name: 'Delete' })).toBeVisible();
    await expect(page.getByRole('button', { name: /add to release/i })).not.toBeVisible();
  });
});
