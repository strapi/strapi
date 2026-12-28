import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

test.describe('Media Library - Search scope', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('searches the current folder and its subfolders, or all media on demand', async ({
    page,
  }) => {
    const assets = new AssetsPage(page);
    await assets.goto();
    await assets.switchToTableView();

    await test.step('one image at the root, one two folders down', async () => {
      await assets.uploadWithFilePicker(UPLOADS.image1);
      await assets.uploadProgress.complete();

      await assets.createFolder('outer');
      await assets.openFolder('outer');

      await assets.createFolder('inner');
      await assets.openFolder('inner');

      await assets.uploadWithFilePicker(UPLOADS.image2);
      await assets.uploadProgress.complete();

      await assets.treeFolder('outer').click();
      await expect(assets.heading).toContainText('outer');
    });

    await test.step('a search inside a folder covers its subfolders only', async () => {
      await assets.searchBox.fill('test-image');

      await expect(assets.row('test-image-2.jpg')).toBeVisible();
      await expect(assets.row('test-image-1.jpg')).not.toBeVisible();
      await expect(assets.searchResultCount).toHaveText('1 result');
      // The header keeps naming the folder being searched.
      await expect(assets.heading).toContainText('outer');
      await expect(assets.searchAllSwitch).not.toBeChecked();
    });

    await test.step('"Search all media" widens it to the whole library', async () => {
      await assets.searchAllSwitch.click();

      await expect(page).toHaveURL(/searchAll=true/);
      await expect(assets.row('test-image-1.jpg')).toBeVisible();
      await expect(assets.row('test-image-2.jpg')).toBeVisible();
      await expect(assets.searchResultCount).toHaveText('2 results');
    });

    await test.step('opening another folder resets the search and the switch', async () => {
      await assets.homeTreeRow.click();

      await expect(page).not.toHaveURL(/searchAll|_q=/);
      await expect(assets.searchBox).toHaveValue('');
      await expect(assets.searchAllSwitch).not.toBeVisible();
    });
  });
});
