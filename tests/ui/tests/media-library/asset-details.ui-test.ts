import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetDetailsDrawer, AssetsPage } from '../../pages';
import { Notifications } from '../../components';

test.describe('Media Library - Asset Details Drawer', () => {
  // The base seed's media, back before each test: the tests edit, move and delete them.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('should open drawer and display file info when clicking an asset', async ({ page }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();

    // Table view
    await assets.switchToTableView();
    await assets.openAsset('ted_lasso_profile.jpeg');

    await expect(drawer.root).toBeVisible();
    await expect(drawer.heading('File info')).toBeVisible();
    await expect(drawer.heading('ted_lasso_profile.jpeg')).toBeVisible();

    // Close the drawer
    await drawer.close();
    await expect(drawer.root).not.toBeVisible();

    // Grid view
    await assets.switchToGridView();
    const assetCard = assets.card('coach_beard_profile.jpg');
    await expect(assetCard).toBeVisible();
    await assetCard.click();

    await expect(drawer.root).toBeVisible();
    await expect(drawer.heading('File info')).toBeVisible();
    await expect(drawer.heading('coach_beard_profile.jpg')).toBeVisible();
  });

  test('should edit file metadata and move the asset to a folder via the Location select', async ({
    page,
  }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();

    // Create a destination folder so the Location select has an option beyond
    // the Media Library root, and reload so the assets list re-renders with it.
    await assets.createFolder('Coaching Staff');
    await assets.goto();

    // Open the details drawer from the table view.
    await assets.switchToTableView();
    await assets.openAsset('ted_lasso_profile.jpeg');
    await expect(drawer.root).toBeVisible();

    // Save should start disabled — nothing has changed yet.
    await expect(drawer.saveButton).toBeDisabled();

    // Edit File name and Alternative text.
    await drawer.fill('File name', 'head_coach_profile.jpeg');
    await drawer.fill('Alternative text', 'Head coach Ted Lasso');

    // Move the asset into the new folder via the Location select. The popover
    // renders in a Radix portal above the drawer (z-index dialog < popover).
    await drawer.selectLocation('Coaching Staff');

    await expect(drawer.saveButton).toBeEnabled();
    await drawer.save();
    // The drawer reports its own result in a local Alert rather than the global
    // Notifications region. The alert clears itself after 5s, hence waiting on it
    // rather than asserting later.
    await expect(drawer.toast('File updated')).toBeVisible();

    // Drawer stays open; assert the inputs reflect the persisted values after
    // the RTK Query refetch resolves.
    await expect(drawer.textField('File name')).toHaveValue('head_coach_profile.jpeg');
    await expect(drawer.textField('Alternative text')).toHaveValue('Head coach Ted Lasso');
    await expect(drawer.location).toContainText('Coaching Staff');

    // Close the drawer, navigate into the destination folder, and confirm the
    // renamed asset landed there. The original name should no longer appear
    // at the Media Library root.
    await drawer.close();
    await expect(drawer.root).not.toBeVisible();

    await assets.switchToGridView();
    await expect(assets.card('ted_lasso_profile.jpeg')).toHaveCount(0);

    await assets.openFolder('Coaching Staff');
    await expect(assets.card('head_coach_profile.jpeg')).toBeVisible();
  });

  test('should delete an asset from the drawer and remove it from the list', async ({ page }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();

    // Confirm the asset is in the list before deleting.
    await assets.switchToGridView();
    await expect(assets.card('ted_lasso_profile.jpeg')).toBeVisible();

    await assets.openAsset('ted_lasso_profile.jpeg');
    await expect(drawer.root).toBeVisible();

    await drawer.delete();

    // Drawer closes after a successful delete, success notification fires.
    await expect(drawer.root).not.toBeVisible({ timeout: 5000 });
    await expect(new Notifications(page).get(/been deleted/)).toBeVisible();

    // Asset is gone from the grid view.
    await expect(assets.card('ted_lasso_profile.jpeg')).toHaveCount(0);
  });

  test('should replace an asset binary from the drawer and refresh the details', async ({
    page,
  }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();

    await assets.switchToGridView();
    await assets.openAsset('ted_lasso_profile.jpeg');
    await expect(drawer.root).toBeVisible();

    await drawer.replace(UPLOADS.image);

    // In-drawer toast confirms success — the drawer stays open and the
    // metadata refreshes via the RTK Query cache invalidation.
    await expect(drawer.toast(/File replaced/i)).toBeVisible({ timeout: 10000 });

    // Drawer remains open after a successful replace.
    await expect(drawer.root).toBeVisible();
  });
});
