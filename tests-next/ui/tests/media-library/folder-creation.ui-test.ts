import { BASE_SEED, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';
import { Notifications } from '../../components';

test.describe('Media Library - Folder Creation', () => {
  // A library with the base seed's media, back before each test: the tests create folders.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('should create a folder from the root', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.openCreateFolderDialog();
    await expect(assets.createFolderDialog).toBeVisible();
    await expect(assets.createFolderDialog).toHaveAccessibleName('New folder in Home');

    await assets.folderNameField.fill('Test Folder');
    await assets.submitCreateFolder();

    await expect(new Notifications(page).get('Folder has been created')).toBeVisible();

    await assets.switchToGridView();
    await expect(assets.card('Test Folder')).toBeVisible();
  });

  test('should create a subfolder inside an existing folder', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    // Create a parent folder first
    await assets.createFolder('Parent Folder');

    // Navigate into the parent folder
    await assets.switchToGridView();
    await assets.openFolder('Parent Folder');

    // Dialog title should reflect the parent folder name
    await assets.openCreateFolderDialog();
    await expect(assets.createFolderDialog).toBeVisible();
    await expect(assets.createFolderDialog).toHaveAccessibleName('New folder in Parent Folder');

    // Create a subfolder
    await assets.folderNameField.fill('Sub Folder');
    await assets.submitCreateFolder();

    await expect(new Notifications(page).get('Folder has been created')).toBeVisible();

    await expect(assets.card('Sub Folder')).toBeVisible();
  });

  test('should cancel folder creation', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.openCreateFolderDialog();
    await expect(assets.createFolderDialog).toBeVisible();
    await assets.folderNameField.fill('Cancelled Folder');

    await assets.cancelCreateFolder();
    await assets.confirmDiscardChanges();

    await expect(assets.createFolderDialog).not.toBeVisible();
    await expect(assets.item('Cancelled Folder')).not.toBeVisible();
    await expect(assets.treeFolder('Cancelled Folder')).not.toBeVisible();
  });

  test('should show inline error for duplicate folder name', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    // Create a folder named "Duplicate"
    await assets.createFolder('Duplicate');

    // Try to create another folder with the same name
    await assets.openCreateFolderDialog();
    await assets.folderNameField.fill('Duplicate');
    await assets.submitCreateFolder();

    // Inline error should appear below the input
    await expect(assets.folderNameError).toContainText(/already exists/i);
  });

  test('should reset form when dialog is reopened', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    // Open dialog, type a name, then cancel and discard the typed name
    await assets.openCreateFolderDialog();
    await assets.folderNameField.fill('Some Folder');
    await assets.cancelCreateFolder();
    await assets.confirmDiscardChanges();
    await expect(assets.createFolderDialog).toBeHidden();

    // Reopen — input should be empty, no error visible
    await assets.openCreateFolderDialog();
    await expect(assets.folderNameField).toHaveValue('');
    await expect(assets.folderNameError).not.toBeVisible();
  });
});
