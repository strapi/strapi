import { BASE_SEED, expect, test } from '../../../fixtures';
import { EditViewPage, RelationField, RelationModal } from '../../../pages';

import { openShop } from './steps';

test.describe('Relations on the fly - Create a Relation inside a component and Save', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'shop')).toBe(true);
    await page.goto('/admin');
  });

  test('I want to create a relation inside a component, and save', async ({ page }) => {
    const modal = new RelationModal(page);
    const products = new RelationField(page, 'products');

    // Step 1. Go to the Shop single-type
    await openShop(page);
    // Step 2. Choose the product carousel component and open its toggle
    await new EditViewPage(page).toggleComponent('Product carousel');
    // Step 3. Create a product from the relation field
    await products.createRelation();
    await expect(modal.title('Create a relation')).toBeVisible();
    await expect(modal.heading('Untitled')).toBeVisible();

    // Change the name of the product
    const name = modal.textField('name');
    await name.fill('Nike Zoom Kd Iv Gold C800');

    // Step 5. Save the related document as draft
    await modal.saveButton.click();
    await expect(name).toHaveValue('Nike Zoom Kd Iv Gold C800');
    await expect(modal.status('draft')).toBeVisible();

    // Step 6. Close the relation modal to see the updated relation on the root document
    await expect(modal.title('Edit a relation')).toBeVisible();
    await modal.closeButton.click();

    await expect(products.relation('Nike Zoom Kd Iv Gold C800')).toBeVisible();
  });
});
