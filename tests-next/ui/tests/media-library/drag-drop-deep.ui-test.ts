import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

test.describe('Media Library - Drag and Drop Deep', () => {
  // A library with the base seed's media, back before each test: the tests move items.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('moves a file onto a sidebar folder row', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Tree Destination');
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await assets.dragItemToTreeFolder('test-image.jpg', 'Tree Destination');

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.row('test-image.jpg')).not.toBeVisible();
  });

  test('spring-loads a collapsed sidebar folder and drops into a child', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Parent Folder');
    await assets.openFolder('Parent Folder');
    await assets.createFolder('Child Folder');
    await assets.homeTreeRow.click();
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await expect(assets.treeFolder('Child Folder')).not.toBeVisible();
    // Hovering the collapsed folder while dragging opens it: its child shows.
    await assets.dragItemOver('test-image.jpg', assets.treeFolder('Parent Folder'));
    await expect(assets.treeFolder('Child Folder')).toBeVisible();
    await assets.dropDraggedItemOn(assets.treeFolder('Child Folder'));

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.row('test-image.jpg')).not.toBeVisible();
  });

  test('drops into a folder hidden by a deep branch', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    // Depth 4 is the first level whose branch folds: Depth 1 → 2 hide behind
    // the summary row, Depth 3 stays visible as the open folder's parent.
    for (const name of ['Depth 0', 'Depth 1', 'Depth 2', 'Depth 3', 'Depth 4']) {
      await assets.createFolder(name);
      await assets.openFolder(name);
    }
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    const summaryRow = assets.hiddenAncestorsTreeRow;
    await expect(summaryRow).toHaveAttribute('aria-expanded', 'false');
    await expect(assets.treeFolder('Depth 1')).not.toBeVisible();

    await assets.switchToTableView();
    await assets.dragItemOver('test-image.jpg', summaryRow);
    await expect(summaryRow).toHaveAttribute('aria-expanded', 'true');
    await assets.dropDraggedItemOn(assets.treeFolder('Depth 1'));

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.row('test-image.jpg')).not.toBeVisible();

    await assets.homeTreeRow.click();
    await assets.openFolder('Depth 0');
    await assets.openFolder('Depth 1');
    await expect(assets.item('test-image.jpg')).toBeVisible();
  });

  test('moves a nested item onto Home', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Nested Home Test');
    await assets.openFolder('Nested Home Test');
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await assets.dragItemToHome('test-image.jpg');

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.row('test-image.jpg')).not.toBeVisible();
  });

  test('does not move a folder onto one of its descendants in the tree', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Ancestor');
    await assets.openFolder('Ancestor');
    await assets.createFolder('Descendant');
    await assets.homeTreeRow.click();

    await assets.switchToTableView();
    await assets.dragItemOver('Ancestor', assets.treeFolder('Ancestor'));
    await expect(assets.treeFolder('Descendant')).toBeVisible();
    await assets.dropDraggedItemOn(assets.treeFolder('Descendant'));

    await expect(assets.row('Ancestor')).toBeVisible();
    await expect(assets.moveSuccessNotification).not.toBeVisible();
  });

  test('moves a mixed selection onto a sidebar folder and clears selection', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Multi Dest');
    await assets.createFolder('Selected Folder');
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    await assets.switchToTableView();
    await assets.select('Selected Folder');
    await assets.select('test-image.jpg');

    await expect(assets.bulkActionsBar).toBeVisible();

    await assets.dragItemToTreeFolder('test-image.jpg', 'Multi Dest');

    await expect(assets.moveSuccessNotification).toBeVisible();
    await expect(assets.row('test-image.jpg')).not.toBeVisible();
    await expect(assets.row('Selected Folder')).not.toBeVisible();
    await expect(assets.bulkActionsBar).not.toBeVisible();
  });
});
