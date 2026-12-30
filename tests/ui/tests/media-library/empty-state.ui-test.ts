import { UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

// No seed: the app's empty database is the empty library these tests need. (The legacy spec
// imported `with-admin`, then deleted its nine files through the upload API.)
test.describe('Media Library - Empty state', () => {
  // Back to the empty library before each test: the first one uploads.
  test.use({ resetScope: 'test' });

  test('shows the empty state and uploads through the Add assets button', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    // Fresh library: designed empty state instead of a bare message.
    await expect(assets.emptyState).toBeVisible();
    await expect(assets.emptyStateDescription).toBeVisible();

    // "Add assets" opens the same file picker as New > File upload.
    const fileChooserPromise = page.waitForEvent('filechooser');
    await assets.addAssetsButton.click();
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles(UPLOADS.image);

    await assets.uploadProgress.complete();

    // Content present → empty state gone.
    await expect(assets.emptyState).not.toBeVisible();
    await expect(assets.item('test-image.jpg')).toBeVisible();
  });

  test('shows the empty state inside an empty folder', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Empty folder');
    await assets.openFolder('Empty folder');

    await expect(assets.emptyState).toBeVisible();
    await expect(assets.addAssetsButton).toBeVisible();
  });
});
