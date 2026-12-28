import { CREDENTIALS, expect, test } from '../../fixtures';
import { ContentTypeBuilderPage, HomePage } from '../../pages';

/**
 * EE only, as in the legacy spec (`edition === 'EE'`): `@ee`, so CE runs leave it out. The tour of
 * the Content-Type Builder only; the overview is in tests/admin/guided-tour.ui-test.ts.
 */
test.describe('Guided tour - Content Type Builder (AI Chat)', () => {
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

  test(
    'should see the ai content-type-builder tour if ai isenabled',
    { tag: '@ee' },
    async ({ page }) => {
      const builder = new ContentTypeBuilderPage(page);

      await new HomePage(page).guidedTour.start('Create your schema').click();
      await expect(builder.tourStep('Welcome to the Content-Type Builder!')).toBeVisible();

      // Check if AI feature is enabled
      const isAiEnabled = await page.evaluate(() => {
        return (
          window as unknown as { strapi: { features: { isEnabled: (name: string) => boolean } } }
        ).strapi.features.isEnabled('cms-ai');
      });
      if (isAiEnabled) {
        await builder.tourNextButton.click();
        await expect(builder.tourStep('Time to get started!')).toBeVisible();
        await builder.tourNextButton.click();
        // Check if the AI chat is opened
        await expect(builder.aiChatInput).toBeVisible();
      }
    }
  );
});
