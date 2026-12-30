import { BASE_SEED, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';

test.describe('Media Library - Sticky header', () => {
  test.use({ seedPlan: BASE_SEED });

  test.beforeEach(async ({ seeded, page }) => {
    expect(seeded.media).toHaveLength(9);
    // Short enough for the seeded list to scroll.
    await page.setViewportSize({ width: 1280, height: 500 });
  });

  // The header shrinks because the list scrolled. If that made the page shorter, a list that
  // barely overflows would stop scrolling, and the header would grow back and move the rows.
  for (const filtered of [false, true]) {
    test(`shrinks on scroll without changing the height of the page${
      filtered ? ', with a filter applied' : ''
    }`, async ({ page }) => {
      const assets = new AssetsPage(page);
      await assets.goto();
      await assets.switchToTableView();
      if (filtered) {
        await assets.filterBy('Type', 'Picture');
        await expect(assets.filterBadges).toHaveCount(1);
      }
      await expect(assets.row('ted_lasso_profile.jpeg')).toBeVisible();

      const atRest = await assets.scrollLayout();
      await assets.scrollList(200);
      await expect
        .poll(async () => (await assets.scrollLayout()).headerHeight)
        .toBeLessThan(atRest.headerHeight);

      expect((await assets.scrollLayout()).pageHeight).toBe(atRest.pageHeight);
    });
  }
});
