import { runScheduledRelease } from '@strapi/tests-shared';

import { BASE_SEED, expect, test } from '../../fixtures';
import {
  AddToReleaseDialog,
  ListViewPage,
  ReleaseDetailsPage,
  ReleasesColumn,
  ReleasesPage,
} from '../../pages';

import {
  PENDING_RELEASE,
  RELEASED_RELEASE as OLDEST_RELEASE,
  adminApi,
  createReleaseOfMatches,
  publishRelease,
  seedWithAdminReleases,
} from './release-api';

const READY_MATCH = { kit_man: 'Will Kitman', opponent: 'West Ham' };
// Publishing a match requires its opponent
const NOT_READY_MATCHES = [{ kit_man: 'Nathan Shelley' }, { kit_man: 'Roy Kent' }];

// The browser's zone, as the legacy suite's config set it
const BROWSER_TIMEZONE = 'Europe/Paris';

/**
 * The absolute date and time of the schedule column, as the list formats it in the given zone
 */
const formatScheduleTime = (date: Date, timeZone: string) =>
  `${date.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone })} • ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hourCycle: 'h23', timeZone })}`;

/** Tomorrow at this UTC time, so a schedule is always in the future. */
const tomorrowAtUTC = (hours: number, minutes: number) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 1);
  date.setUTCHours(hours, minutes, 0, 0);
  return date;
};

test.describe('Releases page', { tag: '@ee' }, () => {
  // The base seed's entries and the releases of the legacy data, again before each test
  test.use({
    seedPlan: BASE_SEED,
    resetScope: 'test',
    requires: { ee: ['cms-content-releases'] },
    timezoneId: BROWSER_TIMEZONE,
  });

  test.beforeEach(async ({ page, storageStates, seeded }) => {
    await seedWithAdminReleases(adminApi(page, storageStates), seeded);
  });

  test('a pending release shows how many of its entries are ready, and its release mode decides its status', async ({
    page,
    storageStates,
    seed,
  }) => {
    const api = adminApi(page, storageStates);
    const releases = new ReleasesPage(page);
    await createReleaseOfMatches(api, seed, {
      name: 'Derby day',
      releaseCondition: 'all_or_nothing',
      matches: [READY_MATCH, ...NOT_READY_MATCHES],
    });
    await createReleaseOfMatches(api, seed, {
      name: 'Charity match',
      releaseCondition: 'allow_partial',
      matches: [READY_MATCH, ...NOT_READY_MATCHES],
    });

    await releases.goto();

    // Nothing goes out unless every entry is ready
    const allRequired = releases.row('Derby day');
    await expect(allRequired).toContainText('Blocked');
    await expect(allRequired).toContainText('All required');
    await expect(allRequired).toContainText(/3\s+entries/);
    await expect(allRequired).toContainText(/1\s+of\s+3\s+ready/);
    await expect(allRequired).toContainText('Not scheduled');

    // The ready entry can go out on its own
    const partial = releases.row('Charity match');
    await expect(partial).toContainText('Ready');
    await expect(partial).toContainText('Allow partial');
    await expect(partial).toContainText(/1\s+of\s+3\s+ready/);
  });

  test('a release that ran shows its outcome, not its readiness', async ({
    page,
    storageStates,
    seed,
  }) => {
    const api = adminApi(page, storageStates);
    const releases = new ReleasesPage(page);
    const partialId = await createReleaseOfMatches(api, seed, {
      name: 'Cup final',
      releaseCondition: 'allow_partial',
      matches: [READY_MATCH, ...NOT_READY_MATCHES],
    });
    await publishRelease(api, partialId);
    const doneId = await createReleaseOfMatches(api, seed, {
      name: 'League opener',
      releaseCondition: 'all_or_nothing',
      matches: [READY_MATCH],
    });
    await publishRelease(api, doneId);

    await releases.goto();

    // Published by hand: the schedule column shows the schedule, which they never had
    const partial = releases.row('Cup final');
    await expect(partial).toContainText('Partial');
    await expect(partial).toContainText(/3\s+entries/);
    await expect(partial).toContainText('Not scheduled');
    await expect(partial).not.toContainText(/of\s+\d+\s+ready/);

    const done = releases.row('League opener');
    await expect(done).toContainText('Done');
    await expect(done).toContainText(/1\s+entry/);
    await expect(done).toContainText('Not scheduled');
  });

  test('a scheduled release that could not go out shows as failed', async ({
    page,
    storageStates,
    seed,
    server,
  }) => {
    const api = adminApi(page, storageStates);
    const releases = new ReleasesPage(page);
    // Entries that can't be published: nothing goes out when it runs. Only the scheduler's run
    // records a failed run (a manual publish of a blocked release is refused before it runs), so
    // the test plugin runs the release's scheduled job now instead of waiting for its date.
    const scheduledAt = tomorrowAtUTC(12, 0);
    const releaseId = await createReleaseOfMatches(api, seed, {
      name: 'Away game',
      releaseCondition: 'all_or_nothing',
      matches: [READY_MATCH, ...NOT_READY_MATCHES],
      schedule: { scheduledAt, timezone: BROWSER_TIMEZONE },
    });
    expect((await runScheduledRelease(server, releaseId)).outcome).toBe('failed');

    await releases.goto();

    const row = releases.row('Away game');
    await expect(row).toContainText('Failed');
    await expect(row).toContainText('All required');
    await expect(row).toContainText(/3\s+entries/);
    // The schedule column shows the release's date. The legacy test ran the release seconds after
    // that date, and checked the time it ran: the same minute.
    await expect(row).toContainText(formatScheduleTime(scheduledAt, BROWSER_TIMEZONE));
    await expect(row).not.toContainText(/of\s+\d+\s+ready/);
  });

  test('a scheduled release shows its date and time in its own timezone', async ({
    page,
    storageStates,
    seed,
  }) => {
    const releases = new ReleasesPage(page);
    // 23:30 UTC is 08:30 the next morning in Tokyo, and past midnight in the browser's zone
    const scheduledAt = tomorrowAtUTC(23, 30);
    await createReleaseOfMatches(adminApi(page, storageStates), seed, {
      name: 'Tokyo launch',
      releaseCondition: 'all_or_nothing',
      matches: [READY_MATCH],
      schedule: { scheduledAt, timezone: 'Asia/Tokyo' },
    });

    await releases.goto();

    const tokyoTime = `${formatScheduleTime(scheduledAt, 'Asia/Tokyo')} UTC+09:00`;
    await expect(releases.row('Tokyo launch')).toContainText(tokyoTime);
    // Hovering the relative time tells the same time, not the browser's
    await expect(releases.scheduleTime('Tokyo launch')).toHaveAttribute('title', tokyoTime);
  });

  test('pending and released releases are paginated together, most recently updated first', async ({
    page,
    storageStates,
    seed,
  }) => {
    const api = adminApi(page, storageStates);
    const releases = new ReleasesPage(page);
    // With the 2 seeded releases, one more than the 10 of a page. Each is released as soon as it's
    // created: the license can cap pending releases, and the seed already holds one. None is
    // scheduled, so they're listed most recently updated first
    for (let index = 1; index <= 9; index += 1) {
      const releaseId = await createReleaseOfMatches(api, seed, {
        name: `Sprint ${index}`,
        releaseCondition: 'allow_partial',
        matches: [],
      });
      await publishRelease(api, releaseId);
    }

    await releases.goto();

    await expect(releases.releaseCount(11)).toBeVisible();
    await expect(releases.rows).toHaveCount(10);
    // The 10 rows of the first page, in order: the last released first, then the pending release
    await expect(releases.rows).toContainText([
      ...Array.from({ length: 9 }, (_, index) => `Sprint ${9 - index}`),
      PENDING_RELEASE,
    ]);

    await releases.goToNextPage();

    await expect(releases.rows).toHaveCount(1);
    await expect(releases.row(OLDEST_RELEASE)).toBeVisible();
    await expect(releases.releaseCount(11)).toBeVisible();
  });

  test('a user can open a release from anywhere on its row', async ({ page }) => {
    const releases = new ReleasesPage(page);
    const details = new ReleaseDetailsPage(page);
    await releases.goto();

    await releases.rowText(PENDING_RELEASE, 'Not scheduled').click();

    await expect(page).toHaveURL(/\/admin\/plugins\/content-releases\/\d+/);
    await expect(details.heading(PENDING_RELEASE)).toBeVisible();
  });

  test('A user should be able to create a release without scheduling it and see it first in the list', async ({
    page,
  }) => {
    const releases = new ReleasesPage(page);
    await releases.goto();
    await releases.createRelease('The Diamond Dogs');

    await releases.goto();
    // First of the 3 releases
    await expect(releases.rows).toHaveCount(3);
    await expect(releases.rows).toContainText(['The Diamond Dogs', PENDING_RELEASE]);
    await expect(releases.rows).toContainText(['The Diamond Dogs', OLDEST_RELEASE]);
    await expect(releases.row('The Diamond Dogs')).toContainText('Not scheduled');
  });

  test('A user should be able to create a release with scheduling info and see it after the unscheduled ones', async ({
    page,
  }) => {
    const releases = new ReleasesPage(page);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);

    await releases.goto();
    await releases.createRelease('The Diamond Dogs', { date: tomorrow, time: '08:00' });

    await releases.goto();
    // The schedule sort, the default, lists the seeded releases first: they have no schedule
    // Last of the 3 releases
    await expect(releases.rows).toHaveCount(3);
    await expect(releases.rows).toContainText([PENDING_RELEASE, 'The Diamond Dogs']);
    await expect(releases.rows).toContainText([OLDEST_RELEASE, 'The Diamond Dogs']);
    await expect(releases.row('The Diamond Dogs')).not.toContainText('Not scheduled');
  });

  test('A user should be able to perform bulk release on entries', async ({ page }) => {
    const releases = new ReleasesPage(page);
    const details = new ReleaseDetailsPage(page);
    const list = new ListViewPage(page);
    const dialog = new AddToReleaseDialog(page);
    const column = new ReleasesColumn(page);

    await test.step('bulk release', async () => {
      await releases.goto();
      await releases.createRelease('The Diamond Dogs');

      // The empty release links to the content manager
      await details.openContentManager();
      await expect(list.heading('Article')).toBeVisible();

      await list.selectAll.check();
      await dialog.openFromBulkActions();
      await dialog.selectRelease('The Diamond Dogs');
      await dialog.selectBulkAction('unpublish');
      await dialog.addEntries();
    });

    await test.step('releases should be updated in the release column of list view', async () => {
      // The other article is in the seeded release too: this one is in the new release only
      await column.button('Why I prefer football over soccer', '1 release').click();
      await expect(column.release('The Diamond Dogs')).toBeVisible();
    });
  });

  test.describe('without draft & publish', () => {
    // Categories have no draft & publish: one entry, so the list has a row to select
    test.use({
      seedPlan: {
        ...BASE_SEED,
        entries: [
          ...BASE_SEED.entries,
          { uid: 'api::category.category', locale: 'en', data: { shorttext: 'Kits' } },
        ],
      },
    });

    test('Should not show "add to release" bulk action for content types without draft & publish enabled', async ({
      page,
    }) => {
      const list = new ListViewPage(page);
      const dialog = new AddToReleaseDialog(page);

      await list.goto('api::category.category', 'Category');
      await list.selectAllEntries();
      // The bulk actions must be rendered, otherwise the check below passes on an empty bar
      await expect(list.bulkAction('Delete')).toBeVisible();
      await expect(dialog.bulkActionButton).toBeHidden();
    });
  });
});
