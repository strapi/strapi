import { BASE_SEED, expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';

const PRODUCTS_URL = /\/admin\/content-manager\/collection-types\/api::product\.product(\?.*)?$/;
const EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::product\.product\/[^/?]+(\?.*)?$/;

const JERSEY = 'Nike Mens 23/24 Away Stadium Jersey';
const JERSEY_ES = 'Camiseta Nike Masculina 23/24';

test.describe('Locale Isolation', () => {
  // Each test adds the same Spanish locale to the jersey.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'product-away-jersey')).toBe(true);
    await page.goto('/admin');
  });

  /** From the products list: opens the jersey and adds its Spanish locale. */
  const addSpanishLocaleToJersey = async (list: ListViewPage, entry: EditViewPage) => {
    /**
     * Navigate to our products list-view
     */
    await list.open('Products');

    /**
     * Assert we're on the english locale and our document exists
     */
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.row(JERSEY)).toBeVisible();
    await list.openEntry(JERSEY);

    /**
     * Assert we're on the edit view for the document
     */
    await entry.waitFor(JERSEY);

    /**
     * First, create a Spanish locale entry for this document
     */
    await entry.switchLocale('Spanish (es)');
    await entry.waitFor('Untitled');
    await entry.textField('name').fill(JERSEY_ES);
    await entry.saveAndWait();

    /**
     * Switch back to English locale
     */
    await entry.switchLocale('English (en)');
    await entry.waitFor(JERSEY);
  };

  test('As a user I want to verify that modifying a localized field only affects the current locale', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await addSpanishLocaleToJersey(list, entry);
    await expect(page).toHaveURL(EDIT_URL);

    /**
     * Modify a localized field (name) in the English locale
     */
    const modifiedName = `${JERSEY} - Modified`;
    await entry.textField('name').fill(modifiedName);

    /**
     * Save the changes
     */
    await entry.saveAndWait();

    /**
     * Switch to Spanish locale to verify the change only affected English
     */
    await entry.switchLocale('Spanish (es)');
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY_ES);
    await expect(entry.textField('name')).toHaveValue(JERSEY_ES);

    /**
     * Switch back to English to verify our change persisted
     */
    await entry.switchLocale('English (en)');
    await expect(page).toHaveURL(EDIT_URL);

    /**
     * Verify the heading shows the modified name and the textbox has the correct value
     */
    await entry.waitFor(modifiedName);
    await expect(entry.textField('name')).toHaveValue(modifiedName);
  });

  test('As a user I want to verify that publishing only affects the current locale', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await addSpanishLocaleToJersey(list, entry);
    await expect(page).toHaveURL(EDIT_URL);

    /**
     * Publish the English locale
     */
    await entry.publishAndWait();

    /**
     * Navigate back to the list view to check document statuses
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);

    /**
     * Check that English locale shows as published
     */
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.rowStatus(JERSEY, 'published')).toBeVisible();

    /**
     * Switch to Spanish locale to verify it remains in draft state
     */
    await list.selectLocale('Spanish (es)');
    await expect(list.rowStatus(JERSEY_ES, 'draft')).toBeVisible();
  });

  test('As a user I want to verify that modifying a non-localized field affects all locales', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const isAvailable = entry.checkbox('isAvailable');

    await addSpanishLocaleToJersey(list, entry);
    await expect(page).toHaveURL(EDIT_URL);

    /**
     * Modify a non-localized field (isAvailable) in the English locale
     */
    await isAvailable.uncheck();
    await expect(isAvailable).not.toBeChecked();

    /**
     * Save the changes
     */
    await entry.saveAndWait();

    /**
     * Switch to Spanish locale to verify the non-localized field change affected all locales
     */
    await entry.switchLocale('Spanish (es)');
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY_ES);

    /**
     * Verify that the non-localized field (isAvailable) is also unchecked in Spanish locale
     */
    await expect(isAvailable).not.toBeChecked();

    /**
     * Switch back to English to verify the change persisted there too
     */
    await entry.switchLocale('English (en)');
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY);
    await expect(isAvailable).not.toBeChecked();
  });
});
