import { expect, test } from '../../../fixtures';
import { Navigation } from '../../../components';
import { ContentTypeBuilderPage } from '../../../pages';
import { createContentType } from '../fields';

const FOLDER_NAME = 'Persistence Folder';
const CONTENT_TYPE_NAME = 'Foldered Article';

test.describe('Content type folder assignment persistence', () => {
  test.use({ changesSchema: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
    await new ContentTypeBuilderPage(page).openHome();
  });

  test('keeps a content type inside its folder after save and restart', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);

    await builder.createFolder(FOLDER_NAME);
    await expect(builder.menuFolder(FOLDER_NAME)).toBeVisible();

    await createContentType(page, 'collection', {
      name: CONTENT_TYPE_NAME,
      folder: FOLDER_NAME,
      attributes: [{ type: 'text', name: 'title' }],
    });

    const navigation = new Navigation(page);
    await navigation.openContentManager(CONTENT_TYPE_NAME);

    const folderToggle = navigation.contentManagerFolder(FOLDER_NAME);
    await expect(folderToggle).toBeVisible();
    if ((await folderToggle.getAttribute('aria-expanded')) !== 'true') {
      await folderToggle.click();
    }

    await expect(navigation.contentManagerFolderLink(FOLDER_NAME, CONTENT_TYPE_NAME)).toBeVisible();
  });
});
