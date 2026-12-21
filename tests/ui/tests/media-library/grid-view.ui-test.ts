import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

test.describe('Media Library - Grid View', () => {
  // A library with the base seed's media, back before each test: the view choice and uploads
  // are saved.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test.describe('View Toggle', () => {
    test('should switch between grid and table views', async ({ page }) => {
      const assets = new AssetsPage(page);
      await assets.goto();

      // Switch to table view
      await assets.tableViewButton.click();
      await expect(assets.gridViewButton).not.toBeChecked();

      // Switch back to grid view
      await assets.gridViewButton.click();
      await expect(assets.gridViewButton).toBeChecked();
    });

    test('should persist view preference', async ({ page }) => {
      const assets = new AssetsPage(page);
      await assets.goto();

      // Switch to table view
      await assets.switchToTableView();

      // Reload page
      await page.reload();
      await expect(assets.heading).toBeVisible();

      // Should still be in table view
      await expect(assets.gridViewButton).not.toBeChecked();
      await expect(assets.tableViewButton).toBeChecked();
    });

    test('should keep the selection when switching views', async ({ page }) => {
      const assets = new AssetsPage(page);
      await assets.goto();

      await assets.uploadWithFilePicker(UPLOADS.image);
      await assets.uploadProgress.complete();

      await assets.switchToTableView();
      await assets.select('test-image.jpg');
      await expect(assets.bulkActionsBar).toContainText('1 item selected');

      // Both views render the same list, so the view is deliberately kept out
      // of the fingerprint that clears the selection (see getListQueryKey).
      await assets.switchToGridView();
      await expect(assets.bulkActionsBar).toContainText('1 item selected');
      await expect(assets.selectionCheckbox('test-image.jpg')).toBeChecked();

      await assets.switchToTableView();
      await expect(assets.bulkActionsBar).toContainText('1 item selected');
      await expect(assets.selectionCheckbox('test-image.jpg')).toBeChecked();
    });
  });

  test.describe('Grid Display', () => {
    test('should display uploaded file as card in grid view', async ({ page }) => {
      const assets = new AssetsPage(page);
      await assets.goto();

      // Ensure we're in grid view
      await assets.gridViewButton.click();
      await expect(assets.gridViewButton).toBeChecked();

      await assets.uploadWithFilePicker(UPLOADS.image);
      await assets.uploadProgress.complete();

      // Verify asset appears as card
      await expect(assets.card('test-image.jpg')).toBeVisible();
    });
  });
});
