import { expect, test } from '../../fixtures';
import { ContentTypeBuilderPage } from '../../pages';

test.describe('Edit View CTB', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('A user should be able to navigate to the Edit View of the content type builder and see the contentype fields', async ({
    page,
  }) => {
    const builder = new ContentTypeBuilderPage(page);

    // Navigate to the Shop single type and verify some essential buttons are visible
    await builder.open('Shop');
    await expect(builder.addFieldToComponentButton).toHaveCount(2);

    await expect(builder.addComponentToZoneButton).toBeVisible();

    await expect(builder.addFieldBelowButton('single')).toBeVisible();
  });
});
