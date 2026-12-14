import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

// Sub-pixel layout rounding only — the modifier centres the chip exactly.
const CHIP_CENTRE_TOLERANCE_PX = 1;

test.describe('Media Library - Drag and Drop Shallow', () => {
  // A library with the base seed's media, back before each test: the tests move items.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('moves a file onto a folder in table view', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Destination');
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await assets.dragItemToFolder('test-image.jpg', 'Destination');

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.row('test-image.jpg')).not.toBeVisible();
    await expect(assets.row('Destination')).toBeVisible();
  });

  test('moves a file onto a folder in grid view', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Grid Destination');
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    await assets.switchToGridView();
    await assets.dragItemToFolder('test-image.jpg', 'Grid Destination');

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.card('test-image.jpg')).not.toBeVisible();
  });

  test('moves a folder onto another folder in table view', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Target Folder');
    await assets.createFolder('Movable Folder');

    await assets.switchToTableView();
    await assets.dragItemToFolder('Movable Folder', 'Target Folder');

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.row('Movable Folder')).not.toBeVisible();
  });

  test('moves a folder onto another folder in grid view', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Grid Target');
    await assets.createFolder('Grid Movable');

    await assets.switchToGridView();
    await assets.dragItemToFolder('Grid Movable', 'Grid Target');

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.card('Grid Movable')).not.toBeVisible();
  });

  test('does not move a folder when dropped onto itself', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Self Folder');

    await assets.switchToTableView();
    await assets.dragFolderToSelf('Self Folder');

    await expect(assets.row('Self Folder')).toBeVisible();
    await expect(assets.moveSuccessNotification).not.toBeVisible();
  });

  test('shows success toast and removes item from current view after drop', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Toast Target');
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    await assets.switchToGridView();
    await assets.dragItemToFolder('test-image.jpg', 'Toast Target');

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.card('test-image.jpg')).not.toBeVisible();
  });
});

test.describe('Media Library - Drag preview', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  for (const view of ['grid', 'table'] as const) {
    test(`keeps the drag preview under the cursor in ${view} view`, async ({ page }) => {
      const assets = new AssetsPage(page);
      await assets.goto();

      await assets.uploadWithFilePicker(UPLOADS.image);
      // The progress dialog, not a toast: uploading emits no notification in this
      // library. It also has to be dismissed before the drag, since it covers the list.
      await assets.uploadProgress.complete();

      if (view === 'grid') {
        await assets.switchToGridView();
      } else {
        await assets.switchToTableView();
      }

      const pointer = await assets.grabItemAndHold('test-image.jpg');

      await expect(assets.dragOverlayChip).toBeVisible();

      const chipBox = await assets.dragOverlayChip.boundingBox();
      expect(chipBox).not.toBeNull();

      // The chip's centre, not merely its bounds: the chip is far wider than it is tall,
      // so "the pointer is somewhere inside it" would accept a regression of half its
      // width horizontally. `AssetsDndProvider` centres it exactly, which the unit test
      // asserts to the pixel — allow a pixel here for sub-pixel layout rounding.
      expect(Math.abs(chipBox!.x + chipBox!.width / 2 - pointer.x)).toBeLessThanOrEqual(
        CHIP_CENTRE_TOLERANCE_PX
      );
      expect(Math.abs(chipBox!.y + chipBox!.height / 2 - pointer.y)).toBeLessThanOrEqual(
        CHIP_CENTRE_TOLERANCE_PX
      );

      await page.mouse.up();
    });
  }
});
