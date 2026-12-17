import { BASE_SEED, CREDENTIALS, expect, test } from '../../fixtures';
import {
  AddToReleaseDialog,
  EditViewPage,
  HomePage,
  ListViewPage,
  ReleasesPage,
} from '../../pages';

import { PENDING_RELEASE, adminApi, seedWithAdminReleases } from './release-api';

const WIDGET = 'Upcoming releases';

test.describe('Homepage - Content Releases Widgets', { tag: '@ee' }, () => {
  // The releases of the legacy data, on the base seed's entries they hold
  test.use({
    seedPlan: BASE_SEED,
    resetScope: 'test',
    requires: { ee: ['cms-content-releases'] },
  });

  test.beforeEach(async ({ page, storageStates, seeded }) => {
    await seedWithAdminReleases(adminApi(page, storageStates), seeded);
    await new HomePage(page).goto(CREDENTIALS.admin.firstname);
  });

  test('a user should see the list of upcoming releases', async ({ page }) => {
    const home = new HomePage(page);
    const releases = new ReleasesPage(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const dialog = new AddToReleaseDialog(page);

    await expect(home.widget(WIDGET)).toBeVisible();

    // Check that the not scheduled release is displayed
    await expect(home.widgetRows(WIDGET)).toContainText([PENDING_RELEASE]);
    await expect(home.widgetCell(WIDGET, PENDING_RELEASE, /not scheduled/i)).toBeVisible();

    // Create a new scheduled release in the future
    const nextReleaseName = 'Next release';
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    await releases.open();
    // Success navigates to the release details page; the toast is too brief to assert reliably in CI.
    await releases.createRelease(nextReleaseName, { date: tomorrow, time: '08:00' });

    // Go back to the homepage
    await home.open();
    // Scheduled releases are listed before undated ones
    await expect(home.widgetRows(WIDGET)).toContainText([nextReleaseName, PENDING_RELEASE]);
    await expect(home.widgetCell(WIDGET, nextReleaseName, nextReleaseName)).toBeVisible();
    await expect(home.widgetCell(WIDGET, nextReleaseName, /empty/i)).toBeVisible();

    // Add an entry to the release
    await list.open('Cat');
    await list.createEntry();
    await entry.textField('age').fill('1');
    await entry.saveAndWait();
    await dialog.openFromEditView();
    await dialog.selectRelease(nextReleaseName);
    await dialog.addEntry();

    // Go back to the homepage and check that the widget was updated
    await home.open();
    await expect(home.widgetCell(WIDGET, nextReleaseName, /blocked/i)).toBeVisible();
  });
});
