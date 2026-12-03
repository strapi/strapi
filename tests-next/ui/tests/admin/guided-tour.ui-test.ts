import { CREDENTIALS, expect, test } from '../../fixtures';
import { HomePage } from '../../pages';

/**
 * CE only, as in the legacy spec (`edition !== 'EE'`): the test has no `@ee` or `@smoke` tag, so
 * only CE runs pick it up (EE runs replay `@ee` and `@smoke` only).
 *
 * "should start and complete each tour" stays in tests/e2e/tests/admin/guided-tour.spec.ts: it
 * saves a content type in the Content-Type Builder (server restart).
 */
test.describe('Guided tour', () => {
  // Explicit size + scale so local headed runs match CI; tour popovers sit near the bottom edge.
  test.use({ deviceScaleFactor: 1, viewport: { width: 1920, height: 1200 } });

  test.beforeEach(async ({ page }) => {
    // The role's storage state turns the tour off (GUIDED_TOUR_OFF): turn it back on.
    await page.addInitScript(() => {
      localStorage.setItem(
        'STRAPI_GUIDED_TOUR',
        JSON.stringify({ enabled: true, completedActions: [] })
      );
    });
    await new HomePage(page).goto(CREDENTIALS.admin.firstname);
  });

  test('should be greeted with the Guided Tour Overview', async ({ page }) => {
    const { guidedTour } = new HomePage(page);

    await expect(guidedTour.heading).toBeVisible();
    await expect(guidedTour.task('Create your schema')).toBeVisible();
    await expect(guidedTour.task('Create and publish content')).toBeVisible();
    await expect(guidedTour.task('Copy an API token')).toBeVisible();
    await expect(guidedTour.task('Deploy your application to Strapi Cloud')).toBeVisible();
  });
});
