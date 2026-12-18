import { BASE_SEED, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

const MOBILE_VIEWPORT = { width: 390, height: 844 };
const MIN_TAP_TARGET = 44;

test.describe('Media Library - Mobile folder breadcrumb', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('climbs back to the parent folders from the page header', async ({ page }) => {
    const assets = new AssetsPage(page);
    await assets.goto();

    await assets.createFolder('Parent');
    await assets.switchToGridView();
    await assets.openFolder('Parent');
    await assets.createFolder('Child');
    await assets.openFolder('Child');

    // Below the breakpoint that hides the folder tree.
    await page.setViewportSize(MOBILE_VIEWPORT);

    await expect(assets.heading).toHaveAccessibleName('Child');
    await expect(assets.itemCount).toHaveText('0 items');

    const home = assets.breadcrumbButton('Home');
    const homeBox = await home.boundingBox();
    expect(homeBox?.width).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
    expect(homeBox?.height).toBeGreaterThanOrEqual(MIN_TAP_TARGET);

    const newBox = await assets.newButton.boundingBox();
    const centerY = (box: typeof homeBox) => (box ? box.y + box.height / 2 : NaN);
    expect(Math.abs(centerY(homeBox) - centerY(newBox))).toBeLessThanOrEqual(1);

    const moreFolders = assets.breadcrumbButton('Show more folders');
    const moreFoldersBox = await moreFolders.boundingBox();
    expect(moreFoldersBox?.width).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
    expect(moreFoldersBox?.height).toBeGreaterThanOrEqual(MIN_TAP_TARGET);

    await moreFolders.click();
    await expect(assets.menuItems).toHaveText(['Parent']);
    await assets.menuItem('Parent').click();

    await expect(assets.heading).toHaveAccessibleName('Parent');
    await expect(moreFolders).toBeHidden();

    await home.click();

    await expect(assets.heading).toHaveAccessibleName(/^Home \(/);
    await expect(assets.breadcrumb).toBeHidden();
  });
});
