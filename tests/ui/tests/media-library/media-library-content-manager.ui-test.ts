import type { APIRequestContext } from '@playwright/test';

import { BASE_SEED, UPLOADS, accessToken, expect, test } from '../../fixtures';
import { AssetDetailsDrawer, BlocksField, EditViewPage, MediaField } from '../../pages';
import { adminResponse } from '../../pages/responses';

/**
 * Journey 6 — Add assets to an entry.
 *
 * An editor fills the single media, multiple media and Blocks fields of one entry
 * through every way of adding an asset, then saves. Critical paths only: the details
 * of each behaviour (search, folders, permissions, allowed types, failed uploads...)
 * are covered by the component tests of the asset picker and the media field.
 *
 * Complex Content is the content type of the ui app that holds a single media,
 * a multiple media and a Blocks field.
 */

// At the root of the library, from the base seed.
const LIBRARY_ASSET = 'ted_lasso_profile.jpeg';
const NEW_CAPTION = 'Ted Lasso, head coach';

const CONTENT_TYPE_UID = 'api::complex.complex';
const CREATE_URL = `/admin/content-manager/collection-types/${CONTENT_TYPE_UID}/create`;

/**
 * The caption of the first asset named `name`, straight from the API: the drawer
 * closing is not proof that the library kept the change.
 */
const getAssetCaption = async (request: APIRequestContext, token: string, name: string) => {
  const listed = await request.get(`/upload/files?filters[name][$eq]=${encodeURIComponent(name)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const [asset] = ((await listed.json())?.results ?? []) as { caption?: string | null }[];
  return asset?.caption ?? null;
};

test.describe('Media Library - Journey 6: Add assets to an entry', () => {
  test.describe.configure({ timeout: 300_000 });
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media.map(({ name }) => name)).toContain(LIBRARY_ASSET);
  });

  test('an editor adds assets to an entry through every path and saves it', async ({
    page,
    storageStates,
  }) => {
    const token = accessToken(storageStates.admin);
    const drawer = new AssetDetailsDrawer(page);
    const entry = new EditViewPage(page);
    const singleMedia = new MediaField(page, 'mediasingle');
    const multipleMedia = new MediaField(page, 'mediamultiple');
    const blocks = new BlocksField(page, 'blocks');

    await test.step('I create a Complex Content entry', async () => {
      await page.goto(CREATE_URL);
      await entry.waitFor('Create an entry');
      await entry.textField('required').fill('Journey 6 entry');
      await expect(singleMedia.addAssetButton).toBeVisible();
    });

    await test.step('I pick a library asset for a single media field', async () => {
      await singleMedia.openAssetPicker();

      await singleMedia.pickAsset(LIBRARY_ASSET);
      await expect(singleMedia.pickerTab('Selected assets')).toContainText('1');

      await singleMedia.confirmPicker();
      await expect(singleMedia.picker).not.toBeVisible();

      await expect(singleMedia.editButton(LIBRARY_ASSET)).toBeVisible();
    });

    await test.step('I edit the asset from the field', async () => {
      const entryUrl = page.url();

      await singleMedia.editButton(LIBRARY_ASSET).click();
      await expect(drawer.root).toBeVisible();
      // The drawer opens over the entry: unlike the Media Library page, no ?assetId= in the URL.
      expect(page.url()).toBe(entryUrl);

      await drawer.fill('Caption', NEW_CAPTION);
      await drawer.save();

      await expect
        .poll(() => getAssetCaption(page.request, token, LIBRARY_ASSET), {
          message: 'the new caption never reached the library',
        })
        .toBe(NEW_CAPTION);

      await drawer.close();
      await expect(drawer.root).not.toBeVisible();
    });

    await test.step('I remove the asset from the field', async () => {
      await singleMedia.removeButton(LIBRARY_ASSET).click();

      await expect(singleMedia.editButton(LIBRARY_ASSET)).not.toBeVisible();
      await expect(singleMedia.dropZone).toBeVisible();
    });

    await test.step('I upload from my device through the Add asset menu', async () => {
      await singleMedia.uploadFromDevice(UPLOADS.image);

      await expect(singleMedia.uploadProgress.root).toBeVisible();
      await singleMedia.uploadProgress.complete();

      await expect(singleMedia.editButton('test-image.jpg')).toBeVisible();
    });

    await test.step('I drop files on a multiple media field', async () => {
      await multipleMedia.dropFiles([UPLOADS.image1, UPLOADS.image2]);

      await expect(multipleMedia.uploadProgress.root).toBeVisible();
      await multipleMedia.uploadProgress.complete();

      // Complex Content lays this field out at half width, so the carousel shows one
      // card at a time. It scrolls to the newest card, the last file of the drop.
      await expect(multipleMedia.cardMenuButton('test-image-2.jpg')).toBeVisible();
      await multipleMedia.previousSlideButton.click();
      await expect(multipleMedia.cardMenuButton('test-image-1.jpg')).toBeVisible();
    });

    await test.step('I drop an image into a Blocks field', async () => {
      await blocks.dragFilesOver(UPLOADS.image2);
      await expect(blocks.dropMessage).toBeVisible();

      await blocks.drop();

      await expect(singleMedia.uploadProgress.root).toBeVisible();
      await singleMedia.uploadProgress.complete();

      // An image block takes the asset's alternative text, or its name when it has none.
      await expect(blocks.image('test-image-2.jpg')).toBeVisible();
    });

    await test.step('I save the entry', async () => {
      // The entry is new, so the first save is a create (POST).
      const created = adminResponse(
        page,
        'POST',
        new RegExp(`/content-manager/collection-types/${CONTENT_TYPE_UID}`)
      );
      await entry.save();
      await created;
      await expect(entry.notification('Saved document')).toBeVisible();

      // Saving a new entry moves from /create to the entry's own URL.
      await expect(page).not.toHaveURL(/\/create$/);
      await page.reload();

      await expect(singleMedia.editButton('test-image.jpg')).toBeVisible();

      // After a reload the carousel starts from the first card: the order was kept.
      await expect(multipleMedia.cardMenuButton('test-image-1.jpg')).toBeVisible();
      await multipleMedia.nextSlideButton.click();
      await expect(multipleMedia.cardMenuButton('test-image-2.jpg')).toBeVisible();

      await expect(blocks.image('test-image-2.jpg')).toBeVisible();
    });
  });
});
