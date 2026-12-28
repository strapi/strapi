import { BASE_SEED, expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage, localeUrl } from '../../pages';

const PRODUCTS_URL = /\/admin\/content-manager\/collection-types\/api::product\.product(\?.*)?$/;
const ARTICLES_URL = /\/admin\/content-manager\/collection-types\/api::article\.article(\?.*)?$/;
const AUTHORS_URL = /\/admin\/content-manager\/collection-types\/api::author\.author(\?.*)?$/;

const JERSEY = 'Nike Mens 23/24 Away Stadium Jersey';
const LOCALES = ['English (en)', 'French (fr)', 'German (de)', 'Spanish (es)'];

test.describe('List view', () => {
  // The second test creates a Spanish product: the first one, run again, expects none.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ uid }) => uid === 'api::product.product')).toBe(true);
    await page.goto('/admin');
  });

  test('As a user I want a locale column to be injected in the table & a locale switcher only if the content-type has i18n enabled.', async ({
    page,
  }) => {
    const list = new ListViewPage(page);

    /**
     * Navigate to the products list-view (this content-type has i18n enabled)
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);

    /**
     * Verify that the page has the injected ListView components for i18n
     * - A locale column
     * - A locale switcher
     */
    await expect(list.row(JERSEY)).toBeVisible();
    await expect(list.cell('Available in')).toBeVisible();
    await expect(list.rowCell(JERSEY, 'English (en) (default)')).toBeVisible();
    await expect(list.availableInButton(JERSEY, 'English (en) (default)')).toBeVisible();
    await expect(list.locales).toBeVisible();
    await list.locales.click();
    for (const locale of LOCALES) {
      await expect(list.localeOption(locale)).toBeVisible();
    }
    await list.localeOption('French (fr)').click();
    await expect(list.locales).toHaveText('French (fr)');
    await expect(page).toHaveURL(localeUrl('fr'));
    await expect(list.emptyState).toBeVisible();

    /**
     * Navigate to the authors list-view (this content-type does not have i18n enabled)
     */
    await list.open('Author');
    await expect(page).toHaveURL(AUTHORS_URL);

    /**
     * Verify that the page does not have the injected ListView components for i18n
     */
    await expect(list.locales).toBeHidden();
    await expect(list.cell('Available in')).toBeHidden();
  });

  test('As a user I want to be able to navigate from one localized content-type to another and persist the last selected locale', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    /**
     * Navigate to the products list-view (this content-type has i18n enabled)
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);

    /**
     * Swap to the Spanish locale and create it.
     */
    await list.selectLocale('Spanish (es)');
    await expect(list.emptyState).toBeVisible();
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await expect(page).toHaveURL(localeUrl('es'));
    await entry
      .textField('name')
      .fill('Programa de la Final de la Copa Carabao 2024 - AFC Richmond Vs Chelsea');
    await entry.publishAndWait();

    /**
     * Go to the list-view and assert that the locale is still Spanish
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);
    await expect(page).toHaveURL(localeUrl('es'));

    /**
     * Go to another localized content-type and assert the locale is still Spanish
     */
    await list.open('Article');
    await expect(page).toHaveURL(ARTICLES_URL);
    await expect(page).toHaveURL(localeUrl('es'));

    /**
     * Go to another non-localized content-type and assert i18n is still in the search params
     */
    await list.open('Author');
    await expect(page).toHaveURL(AUTHORS_URL);
    await expect(page).toHaveURL(localeUrl());

    /**
     * Go back to a localized content-type and assert that the locale persists
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);
    await expect(page).toHaveURL(localeUrl('es'));
  });
});
