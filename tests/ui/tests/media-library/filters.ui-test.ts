import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

test.describe('Media Library - Filters', () => {
  // A library with the base seed's media, back before each test: the tests upload.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('filters by type and hides folders for non-folder values', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('a-folder');
    await assets.uploadWithFilePicker(UPLOADS.image1);
    await assets.uploadProgress.complete();
    await assets.switchToTableView();

    // Type is Picture: the image stays, the folder section disappears.
    await assets.filterBy('Type', 'Picture');

    await expect(assets.filterBadges).toHaveCount(1);
    await expect(assets.filterBadges).toContainText('Type');
    await expect(assets.row('test-image-1.jpg')).toBeVisible();
    // Scoped to the list: 'a-folder' also appears in the sidebar tree.
    await expect(assets.item('a-folder')).not.toBeVisible();

    // Removing the badge restores the folder.
    await assets.removeFilterBadge('Type');
    await expect(assets.item('a-folder')).toBeVisible();
  });

  test('date preset filter excludes fresh uploads with "not within the last"', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.uploadWithFilePicker(UPLOADS.image1);
    await assets.uploadProgress.complete();
    await assets.switchToTableView();

    // Just-uploaded asset is within the last week → visible.
    await assets.filterBy('Creation date', '1 week ago');
    await expect(assets.row('test-image-1.jpg')).toBeVisible();

    // Flip the condition on the badge to "not within the last" → the fresh upload
    // drops out. (Every file of the base seed is fresh too, so the list may empty.)
    await assets.changeFilterCondition('within the last', 'not within the last');

    await expect(assets.row('test-image-1.jpg')).not.toBeVisible();

    // The "nothing matched" state, with a filter nothing satisfies: the library is
    // all images, so Video matches none of them.
    await assets.filterBy('Type', 'Video');
    await expect(assets.noFilterMatch).toBeVisible();

    // Clear filters brings everything back.
    await assets.clearFiltersButton.click();
    await expect(assets.row('test-image-1.jpg')).toBeVisible();
  });

  test('restores filters from the URL after a reload', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.uploadWithFilePicker(UPLOADS.image1);
    await assets.uploadProgress.complete();

    await assets.filterBy('Creation date', '1 week ago');
    await expect(page).toHaveURL(/filters=/);

    await page.reload();

    await expect(assets.filterBadges).toHaveCount(1);
    await expect(assets.filterBadges).toContainText('1 week ago');
  });
});
