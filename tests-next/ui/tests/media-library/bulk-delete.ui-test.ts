import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

test.describe('Media Library - Bulk delete', () => {
  // A library with the base seed's media, back before each test: the tests delete.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('deletes the selected assets from the bulk action bar', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.uploadWithFilePicker([UPLOADS.image1, UPLOADS.image2]);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await assets.select('test-image-1.jpg');
    await assets.select('test-image-2.jpg');

    await expect(assets.bulkActionsBar).toBeVisible();
    await expect(assets.bulkActionsBar).toContainText('2 items selected');

    await assets.bulkDeleteSelection();

    // Assets gone from the list, selection cleared → bar hidden.
    await expect(assets.row('test-image-1.jpg')).not.toBeVisible();
    await expect(assets.row('test-image-2.jpg')).not.toBeVisible();
    await expect(assets.bulkActionsBar).not.toBeVisible();
  });

  test('deletes a selected folder (and its contents) from the bulk action bar', async ({
    page,
  }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Doomed');

    await assets.switchToTableView();
    await assets.select('Doomed');

    await expect(assets.bulkActionsBar).toContainText('1 item selected');

    await assets.bulkDeleteSelection();

    await expect(assets.row('Doomed')).not.toBeVisible();
    await expect(assets.bulkActionsBar).not.toBeVisible();
  });

  test('cancelling the confirm dialog keeps the assets and the selection', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.uploadWithFilePicker(UPLOADS.image1);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await assets.select('test-image-1.jpg');

    await assets.bulkAction('Delete').click();
    await expect(assets.confirmDialog).toContainText('Delete 1 item?');

    await assets.cancelConfirm();

    await expect(assets.row('test-image-1.jpg')).toBeVisible();
    await expect(assets.bulkActionsBar).toBeVisible();
  });
});
