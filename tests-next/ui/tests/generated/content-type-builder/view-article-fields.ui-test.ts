// no-code-e2e: scenario=tests-next/ui/scenarios/content-type-builder/view-article-fields.md id=ctb-view-article-fields hash=a45dfd9faf33
// Generated from tests-next/ui/scenarios/content-type-builder/view-article-fields.md. Do not edit by hand: change the scenario instead.
import { expect, test } from '../../../fixtures';
import { ContentTypeBuilderPage } from '../../../pages';

test.describe('View the fields of the Article content type', () => {
  test(
    'shows the title field with its type and a disabled Save button',
    { tag: ['@extended'] },
    async ({ page }) => {
      const builder = new ContentTypeBuilderPage(page);
      await builder.open();
      await expect(builder.collectionTypeLink('Article')).toBeVisible();

      await builder.openContentType('Article');

      await expect(builder.field('title', 'Text')).toBeVisible();
      await expect(builder.saveButton).toBeDisabled();
    }
  );
});
