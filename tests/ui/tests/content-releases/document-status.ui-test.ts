import { BASE_SEED, expect, test } from '../../fixtures';
import { Notifications } from '../../components';
import {
  AddToReleaseDialog,
  DraftRelationsDialog,
  EditViewPage,
  ListViewPage,
  ReleaseDetailsPage,
  ReleasesPage,
} from '../../pages';

import { PENDING_RELEASE, adminApi, seedWithAdminReleases } from './release-api';

const WEST_HAM = 'West Ham post match analysis';
const FOOTBALL = 'Why I prefer football over soccer';

test.describe('Releases - Document status', { tag: '@ee' }, () => {
  // The base seed's entries and the releases of the legacy data
  test.use({
    seedPlan: BASE_SEED,
    resetScope: 'test',
    requires: { ee: ['cms-content-releases'] },
  });

  test.beforeEach(async ({ page, storageStates, seeded }) => {
    await seedWithAdminReleases(adminApi(page, storageStates), seeded);
    await page.goto('/admin');
  });

  test('should update the document status when a release is published', async ({ page }) => {
    const releaseName = PENDING_RELEASE;
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const releases = new ReleasesPage(page);
    const details = new ReleaseDetailsPage(page);
    const dialog = new AddToReleaseDialog(page);

    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);
    // Its author is a draft: Strapi asks first
    await entry.publishButton.click();
    await new DraftRelationsDialog(page).publishButton.click();
    await new Notifications(page).dismiss('Published document');
    await entry.back();

    await expect(list.rowStatus(WEST_HAM, 'published')).toBeVisible();
    await expect(list.rowStatus(FOOTBALL, 'draft')).toBeVisible();

    // The seeded release unpublishes West Ham; it now also publishes the other article
    await dialog.openFromListRow(FOOTBALL);
    await dialog.selectRelease(releaseName);
    await dialog.addEntry();

    await releases.open();
    await releases.openRelease(releaseName);
    await expect(details.heading(releaseName)).toBeVisible();
    await details.publish();

    await list.open('Article');
    await expect(list.rowStatus(WEST_HAM, 'draft')).toBeVisible();
    await expect(list.rowStatus(FOOTBALL, 'published')).toBeVisible();

    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);
    await expect(entry.documentStatus('draft')).toBeVisible();
  });
});
