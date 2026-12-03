import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

// The base seed has nine media files, so the list is never just what a test uploads.
// Assert the relative order of this test's own items instead.
const ownItems = (names: string[]) => names.filter((name) => name.startsWith('test-image'));

test.describe('Media Library - Sort', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('sorts assets alphabetically in both directions', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.uploadWithFilePicker([UPLOADS.image1, UPLOADS.image2]);
    await assets.uploadProgress.complete();
    await assets.switchToTableView();

    // Default state advertised on the trigger.
    await expect(assets.sortMenuTrigger).toHaveText(/Most recent updates/);

    // Alphabetical — picking a direction replaces the date sort (mutually
    // exclusive). Poll: the re-sorted response can land a tick after the click.
    await assets.sortBy('A to Z');
    await expect
      .poll(() => assets.tableRowNames().then(ownItems))
      .toEqual(['test-image-1.jpg', 'test-image-2.jpg']);

    // Flip to Z to A — order inverts.
    await assets.sortBy('Z to A');
    await expect
      .poll(() => assets.tableRowNames().then(ownItems))
      .toEqual(['test-image-2.jpg', 'test-image-1.jpg']);
  });

  test('mixes folders with files according to the sort rule', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    // "test-image-15" sorts between "test-image-1.jpg" and "test-image-2.jpg".
    await assets.createFolder('test-image-15');
    await assets.uploadWithFilePicker([UPLOADS.image1, UPLOADS.image2]);
    await assets.uploadProgress.complete();
    await assets.switchToTableView();

    await assets.sortBy('A to Z');

    // Folders on top (default): folder first regardless of name.
    await expect
      .poll(() => assets.tableRowNames().then((names) => ownItems(names)[0]))
      .toBe('test-image-15');

    // Mixed: the folder slots between the two files alphabetically.
    await assets.sortBy('Mixed with files');
    await expect
      .poll(() => assets.tableRowNames().then(ownItems))
      .toEqual(['test-image-1.jpg', 'test-image-15', 'test-image-2.jpg']);
  });

  test('restores the sort from the URL after a reload', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.uploadWithFilePicker(UPLOADS.image1);
    await assets.uploadProgress.complete();

    await assets.sortBy('Oldest uploads');
    await expect(page).toHaveURL(/sort=createdAt%3AASC|sort=createdAt:ASC/);

    await page.reload();

    await expect(assets.sortMenuTrigger).toHaveText(/Oldest uploads/);
  });
});
