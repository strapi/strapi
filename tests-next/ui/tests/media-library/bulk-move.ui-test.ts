import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';
import { Notifications } from '../../components';

test.describe('Media Library - Bulk move', () => {
  // A library with the base seed's media, back before each test: the tests move items.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('moves the selected assets into a folder from the bulk action bar', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Marketing team');
    await assets.uploadWithFilePicker([UPLOADS.image1, UPLOADS.image2]);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await assets.select('test-image-1.jpg');
    await assets.select('test-image-2.jpg');

    await expect(assets.bulkActionsBar).toContainText('2 items selected');

    await assets.bulkMoveSelectionTo('Marketing team');

    await expect(
      new Notifications(page).get('2 elements have been moved from Media Library to Marketing team')
    ).toBeVisible();

    // Assets left the current (root) list, selection cleared → bar hidden.
    await expect(assets.row('test-image-1.jpg')).not.toBeVisible();
    await expect(assets.row('test-image-2.jpg')).not.toBeVisible();
    await expect(assets.bulkActionsBar).not.toBeVisible();

    // The assets are inside the destination folder.
    await assets.openFolder('Marketing team');
    await expect(assets.row('test-image-1.jpg')).toBeVisible();
    await expect(assets.row('test-image-2.jpg')).toBeVisible();
  });

  test('moves a selected folder and updates the sidebar folder tree', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Destination');
    await assets.createFolder('Nomad');

    await assets.switchToTableView();
    await assets.select('Nomad');

    await assets.bulkMoveSelectionTo('Destination');

    // The folder left the root list.
    await expect(assets.row('Nomad')).not.toBeVisible();

    // The sidebar tree reflects the new hierarchy: Nomad nests under Destination.
    await assets.treeFolderExpand('Destination').click();
    await expect(assets.treeFolder('Nomad')).toBeVisible();
  });

  test('cancelling the move dialog keeps the assets and the selection', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.uploadWithFilePicker(UPLOADS.image1);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await assets.select('test-image-1.jpg');

    await assets.bulkAction('Move').click();
    await expect(assets.moveDialog).toBeVisible();

    await assets.cancelMove();

    await expect(assets.moveDialog).not.toBeVisible();
    await expect(assets.row('test-image-1.jpg')).toBeVisible();
    await expect(assets.bulkActionsBar).toBeVisible();
  });
});
