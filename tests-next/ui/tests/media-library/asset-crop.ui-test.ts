import { BASE_SEED, expect, test } from '../../fixtures';
import { AssetDetailsDrawer, AssetsPage } from '../../pages';

// From the base seed: 5616×3744, something to crop.
const ASSET = 'ted_lasso_profile.jpeg';

test.describe('Media Library - Crop', () => {
  // The base seed's media, back before each test: a test changes or copies the image.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media.map(({ name }) => name)).toContain(ASSET);
  });

  test('crops an image and applies it to the original', async ({ page }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();
    await assets.switchToGridView();
    await assets.openAsset(ASSET);
    await expect(drawer.root).toBeVisible();

    await drawer.openCropEditor();
    // Default crop area = full image; Apply replaces the binary.
    await drawer.applyCrop();

    await expect(drawer.toast(/File updated/i)).toBeVisible({ timeout: 10000 });
    await expect(drawer.root).toBeVisible();
  });

  test('keeps the image filling the crop area after rotating', async ({ page }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();
    await assets.switchToGridView();
    await assets.openAsset(ASSET);
    await expect(drawer.root).toBeVisible();

    await drawer.openCropEditor();

    /**
     * Two failure modes this guards, neither of which jsdom can see because it has
     * no layout:
     *  - a quarter turn takes the image out of flow, so the crop area (a flex item
     *    sized by that image) collapses and everything disappears;
     *  - the admin's global `img { max-width: 100% }` squares off the reciprocal
     *    sizing, so the image no longer covers the rotated area.
     */
    // Four consecutive right turns walk 90 -> 180 -> 270 -> 0, so the half turn is
    // covered too: it is the one rotation that must stay in flow.
    for (let turn = 0; turn < 4; turn += 1) {
      await drawer.rotateRightButton.click();
      await expect(drawer.cropImage).toBeVisible();

      // Polled rather than measured once: the click re-renders and styled-components
      // swaps the class, so a single read can land before the new layout applies.
      await expect
        .poll(
          async () => {
            const measured = await drawer.cropLayout();
            if (!measured) return null;
            const { image, area } = measured;
            return {
              collapsed: area.width === 0 || area.height === 0,
              fills:
                Math.abs(image.width - area.width) <= 1 &&
                Math.abs(image.height - area.height) <= 1,
            };
          },
          { message: `image should fill the crop area after ${turn + 1} right turn(s)` }
        )
        .toEqual({ collapsed: false, fills: true });
    }
  });

  test('crops an image and saves it as a copy in the same folder', async ({ page }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();
    await assets.switchToGridView();
    await assets.openAsset(ASSET);
    await expect(drawer.root).toBeVisible();

    await drawer.openCropEditor();
    await drawer.saveCropAsCopy();

    await expect(drawer.toast(/Copy created/i)).toBeVisible({ timeout: 10000 });
  });
});
