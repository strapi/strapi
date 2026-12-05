// no-code-e2e: scenario=tests-next/ui/scenarios/media-library/upload-image.md id=media-upload-image hash=51fa2d323c85
// Generated from tests-next/ui/scenarios/media-library/upload-image.md. Do not edit by hand: change the scenario instead.
import { expect, test, UPLOADS } from '../../../fixtures';
import { AssetsPage } from '../../../pages';

test.describe('Upload an image to the Media Library', () => {
  test(
    'uploads a JPEG image and lists it with its file name',
    { tag: ['@critical'] },
    async ({ page }) => {
      const library = new AssetsPage(page);

      await library.goto();
      await expect(library.emptyState).toBeVisible();

      const uploaded = library.uploadResponses(1);
      await library.uploadWithFilePicker(UPLOADS.image);
      await uploaded;

      // The upload ends without an error
      await expect(library.uploadProgress.success).toBeVisible();
      await expect(library.uploadProgress.text(/error|failed/i)).toBeHidden();
      await library.uploadProgress.close();

      await expect(library.item('test-image.jpg')).toBeVisible();
      await expect(library.heading).toContainText('1 item');
    }
  );
});
