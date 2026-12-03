// no-code-e2e: scenario=tests-next/ui/scenarios/content-manager/create-product-with-price.md id=cm-create-product-with-price hash=8789463a3d57
// Generated from tests-next/ui/scenarios/content-manager/create-product-with-price.md. Do not edit by hand: change the scenario instead.
import { expect, test } from '../../../fixtures';
import { EditViewPage, ListViewPage } from '../../../pages';

test.describe('Create a product with a price', () => {
  test(
    'refuses a product without a price, then saves it once priced',
    { tag: ['@extended'] },
    async ({ page }) => {
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);

      await list.goto('api::priced-product.priced-product', 'Priced product');
      await list.createEntry();
      await entry.textField('name').fill('Chair');

      // Save without a price
      await entry.save();
      await expect(entry.validationErrors).toBeVisible();
      await expect(entry.text('This value is required.')).toBeVisible();

      await entry.textField('price').fill('49.90');
      await entry.save();
      await expect(entry.notification('Saved document')).toBeVisible();

      await entry.back();
      await expect(list.heading('Priced product')).toBeVisible();
      await expect(list.cell('Chair')).toBeVisible();
    }
  );
});
