import { expect, test } from '../../../fixtures';
import { Notifications } from '../../../components';
import { EditViewPage, ListViewPage } from '../../../pages';

// A saved product's edit view: the create view navigates there after the first save.
const PRODUCT_EDIT_URL = /\/api::product\.product\/(?!create)[^/?]+/;

test.describe('Conditional Fields - Boolean-controlled conditional text fields', () => {
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('As a user I can see that boolean fields control text field visibility and values are cleared when hidden', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await list.open('Products');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('T-shirt');
    await entry.textField('sku').fill('1');

    await expect(entry.textField('sku')).toBeVisible();
    await entry.textField('sku').fill('5');
    await entry.checkbox('isAvailable').click();
    await expect(entry.checkbox('isAvailable')).not.toBeChecked();
    await expect(entry.textField('sku')).toBeHidden();
    await entry.save();
    await new Notifications(page).dismiss('Saved document');
    // The first save of a new entry reloads the form on the entry's URL: a click made before that
    // would be lost.
    await expect(page).toHaveURL(PRODUCT_EDIT_URL);
    await entry.waitFor('T-shirt');
    await entry.checkbox('isAvailable').click();
    // The legacy spec read the input's textContent, which is always empty: its value is checked.
    await expect(entry.textField('sku')).toHaveValue('');
  });
});
