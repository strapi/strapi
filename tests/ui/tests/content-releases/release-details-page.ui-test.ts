import { BASE_SEED, expect, test } from '../../fixtures';
import {
  AddToReleaseDialog,
  EditViewPage,
  ListViewPage,
  ReleaseDetailsPage,
  ReleasesPage,
} from '../../pages';

import {
  PENDING_RELEASE as releaseName,
  adminApi,
  createReleaseOfMatches,
  seedWithAdminReleases,
} from './release-api';

test.describe('Release page', { tag: '@ee' }, () => {
  // The base seed's entries and the releases of the legacy data, again before each test
  test.use({
    seedPlan: BASE_SEED,
    resetScope: 'test',
    requires: { ee: ['cms-content-releases'] },
  });

  test.beforeEach(async ({ page, storageStates, seeded }) => {
    await seedWithAdminReleases(adminApi(page, storageStates), seeded);
  });

  test.describe('on the seeded release', () => {
    // Every test starts on the seeded release's details page
    test.beforeEach(async ({ page }) => {
      const releases = new ReleasesPage(page);
      await releases.goto();
      await releases.openRelease(releaseName);
      await expect(new ReleaseDetailsPage(page).heading(releaseName)).toBeVisible();
    });

    test('A user should be able to add collection-type and single-type entries to a release and publish the release', async ({
      page,
    }) => {
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);
      const dialog = new AddToReleaseDialog(page);
      const releases = new ReleasesPage(page);
      const details = new ReleaseDetailsPage(page);

      const addEntryToRelease = async () => {
        await dialog.openFromEditView();
        await expect(dialog.action('Publish')).toBeChecked();
        await expect(dialog.continueButton).toBeDisabled();
        await dialog.selectRelease(releaseName);
        await expect(dialog.continueButton).toBeEnabled();
        await dialog.addEntry();
      };

      // Add a collection-type entry to the release
      await list.open('Author');
      await list.openEntry('Led Tasso');
      await expect(page).toHaveURL(/\/content-manager\/collection-types\/api::author\.author\//);
      await entry.waitFor('Led Tasso');
      await addEntryToRelease();

      // Add a single-type entry to the release
      await list.open('Upcoming Matches');
      await expect(page).toHaveURL(
        /\/content-manager\/single-types\/api::upcoming-match\.upcoming-match/
      );
      await addEntryToRelease();

      // Publish the release
      await releases.open();
      await releases.openRelease(releaseName);
      await details.publish();
      await expect(details.heading(releaseName)).toBeVisible();

      // Check the already released release
      await expect(details.publishButton).not.toBeVisible();
      await expect(details.menuButton).not.toBeVisible();
      await expect(details.actionChoiceCell).not.toBeVisible();
      await expect(details.cell('Publish').first()).toBeVisible();
      await expect(details.cell('Done').first()).toBeVisible();
    });

    test('after publishing a release, the CM list view reflects the new status without a manual refresh', async ({
      page,
    }) => {
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);
      const releases = new ReleasesPage(page);
      const details = new ReleaseDetailsPage(page);

      // Add a collection-type entry (default "publish" action) to the release.
      await list.open('Author');
      await list.openEntry('Led Tasso');
      await entry.waitFor('Led Tasso');

      await expect(entry.tab('Published')).toBeDisabled();
      const dialog = new AddToReleaseDialog(page);
      await dialog.openFromEditView();
      await dialog.selectRelease(releaseName);
      await dialog.addEntry();

      // Publish the release.
      await releases.open();
      await releases.openRelease(releaseName);
      await details.publish();
      // the release is published.
      await expect(details.heading(releaseName)).toBeVisible();
      await expect(details.publishButton).not.toBeVisible();

      // Navigate straight to the CM list view (no browser refresh).
      await list.open('Author');
      // the row already shows "Published"
      await expect(list.rowStatus('Led Tasso', 'published')).toBeVisible();
    });

    test('A user should be able to edit and delete a release', async ({ page }) => {
      const details = new ReleaseDetailsPage(page);
      const releases = new ReleasesPage(page);
      const editedEntryName = 'Trent Crimm: Independent';

      // Edit the release
      await details.rename(editedEntryName);
      await expect(details.heading(editedEntryName)).toBeVisible();

      // Delete the release
      await details.delete();
      await expect(releases.releaseLink(editedEntryName)).not.toBeVisible();
    });

    test("A user should be able to change the entry groupings, update an entry's action, remove an entry from a release, and navigate to the entry in the content manager", async ({
      page,
    }) => {
      const details = new ReleaseDetailsPage(page);
      const entry = new EditViewPage(page);

      // Change the entry groupings
      await expect(details.group('Article')).toBeVisible();
      await expect(details.group('Author')).toBeVisible();
      await details.groupBy('Actions');
      await expect(details.group('publish')).toBeVisible();
      await expect(details.group('unpublish')).toBeVisible();

      // The first entry row is NOT the one we will update
      await expect(details.rows).toContainText([
        'Analyse post-match contre West Ham',
        'West Ham post match analysis',
      ]);
      // Update a given row's action
      await expect(
        details.actionRadio('West Ham post match analysis', 'Publish')
      ).not.toBeChecked();
      await details.setAction('West Ham post match analysis', 'Publish');
      await expect(details.actionRadio('West Ham post match analysis', 'Publish')).toBeChecked();
      // The updated is now the first entry row
      await expect(details.rows).toContainText([
        'West Ham post match analysis',
        'Analyse post-match contre West Ham',
      ]);

      // Navigate to a given row's entry in the content-manager
      await details.openEntry('West Ham post match analysis');
      await expect(page).toHaveURL(/\/content-manager\/collection-types\/api::article\.article\//);
      await expect(entry.heading('West Ham post match analysis')).toBeVisible();

      // Return to release page
      await page.goBack();
      await expect(details.heading(releaseName)).toBeVisible();

      // Remove a given row's entry from the release
      await details.removeEntry('West Ham post match analysis');
      await expect(details.entryRow('West Ham post match analysis')).not.toBeVisible();
    });

    // Critical path #23 (workflows.releases-atomic-publish): the seeded release contains a mix of
    // publish and unpublish actions. Applying it must execute every action in one atomic operation.
    test(
      'a release mixing publish and unpublish actions is applied atomically',
      { tag: ['@release'] },
      async ({ page }) => {
        const details = new ReleaseDetailsPage(page);

        // Confirm the release is genuinely mixed: grouped by action it shows both publish and unpublish.
        await details.groupBy('Actions');
        await expect(details.group('publish')).toBeVisible();
        await expect(details.group('unpublish')).toBeVisible();

        // Apply the whole release in one action.
        await details.publish();

        // Atomic apply: the release is now done — its title still shows, there is no Publish button or
        // pending actions left, and both sides of the mix report as processed.
        await expect(details.heading(releaseName)).toBeVisible();
        await expect(details.publishButton).not.toBeVisible();
        await expect(details.actionChoiceCell).not.toBeVisible();
        await expect(details.cell('Publish').first()).toBeVisible();
        await expect(details.cell('Unpublish').first()).toBeVisible();
        await expect(details.skippedReasonButtons).toHaveCount(0);
        await expect(details.tab('Skipped', 0)).toBeVisible();
        // Nothing was skipped, so there is nothing to carry over to a new release
        await expect(details.createFromSkippedButton).toBeHidden();
      }
    );
  });

  // Its own release: starting on the seeded one would only be navigated away from
  test('a release with an entry that is not ready is blocked, shows why and cannot be published', async ({
    page,
    storageStates,
    seed,
  }) => {
    const details = new ReleaseDetailsPage(page);
    const releaseId = await createReleaseOfMatches(adminApi(page, storageStates), seed, {
      name: 'Matchday',
      releaseCondition: 'all_or_nothing',
      matches: [{ kit_man: 'Will Kitman', opponent: 'West Ham' }, { kit_man: 'Roy Kent' }],
    });

    await details.goto(releaseId);

    await expect(details.text('Blocked')).toBeVisible();
    await expect(details.tab('All', 2)).toBeVisible();
    await expect(details.tab('Ready', 1)).toBeVisible();
    await expect(details.tab('Not ready', 1)).toBeVisible();

    await details.tab('Not ready').click();
    await expect(page).toHaveURL(/filter=notReady/);
    await expect(details.entryCell('Roy Kent')).toBeVisible();
    await expect(details.entryCell('Will Kitman')).toHaveCount(0);

    await details.reasonButton('Roy Kent', 'isn’t ready').click();
    // The status, and the reason beside it
    await expect(details.reasonText('Not ready')).toBeVisible();
    await expect(details.reasonText('Validation error')).toBeVisible();
    await expect(details.reasonText('Opponent')).toBeVisible();
    await details.closeReason();

    // Blocked means running now would release nothing
    await expect(details.publishButton).toBeDisabled();
  });
});
