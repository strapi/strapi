import { UPLOADS, expect, test } from '../../../fixtures';
import { ConfirmDialog } from '../../../components';
import { LegacyAssetsPage, LegacyUploadDialog } from '../../../pages';

// The legacy Media Library renders only in an admin built with `useLegacyMediaLibrary`.
test.use({ appVariant: 'legacy-media-library' });

// Regression test for https://github.com/strapi/strapi/issues/25190
// Cancel button in media delete confirmation must not delete the asset
test.describe('Cancel deletion', () => {
  test('as a user I want to cancel the remove-asset confirmation without deleting the asset', async ({
    page,
  }) => {
    const library = new LegacyAssetsPage(page);
    const upload = new LegacyUploadDialog(page);
    const confirmation = new ConfirmDialog(page);

    await library.goto();

    // Upload one asset so we have something to open and attempt to delete
    await library.addAssetsButton.click();
    await upload.addFiles(UPLOADS.image);
    await upload.upload(1);
    // The legacy library shows no notification on upload: the dialog closes
    await expect(upload.root).toBeHidden();

    await library.openAsset('test-image.jpg');
    await library.detailsButton('Delete').click();
    await expect(confirmation.root.getByText('Are you sure?')).toBeVisible();

    await confirmation.cancel();

    // The Details dialog stays open on the asset: it was not deleted
    await expect(library.detailsDialog).toBeVisible();
    await expect(library.detailsButton('Delete')).toBeVisible();
    await library.detailsButton('Finish').click();
    await expect(library.asset('test-image.jpg')).toBeVisible();
  });
});
