import { BASE_SEED, expect, test } from '../../fixtures';
import { ConfirmDialog, Navigation } from '../../components';
import { EditViewPage, FillFromLocaleDialog, ListViewPage, localeUrl } from '../../pages';

const JERSEY = 'Nike Mens 23/24 Away Stadium Jersey';

test.describe('i18n - Fill from another locale', () => {
  test.use({ seedPlan: BASE_SEED });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'shop')).toBe(true);
    await page.goto('/admin');
  });

  test('As a user I want to retrieve localized relations with the fill from another locale feature', async ({
    page,
  }) => {
    // A long scenario: about 20 s on Chromium and 35 s on WebKit in CI, past the 30 s default. The
    // legacy suite gave it 90 s.
    test.slow();

    const navigation = new Navigation(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const fillFrom = new FillFromLocaleDialog(page);

    /**
     * First case: the relation item wasn't created in the requested locale
     */
    await navigation.openContentManager('Shop');
    await entry.waitFor('UK Shop');

    /**
     * Select a product from the product carousel
     */
    await entry.toggleComponent('Product carousel - 23/24 kits');
    await entry.addRelation('products', JERSEY);

    /**
     * Publish the document: its product is a draft
     */
    await entry.publishWithoutRelations();

    /**
     * Switch to Spanish locale to create a new locale entry (empty form)
     */
    await entry.switchLocale('Spanish (es)');

    /**
     * Now we should be on a new document in the es locale with empty form
     */
    await expect(page).toHaveURL(localeUrl('es'));
    await entry.waitFor('Shop');
    await expect(entry.textFieldAt('title')).toHaveValue('');

    /**
     * Open "More document actions" and click "Fill in from another locale"
     */
    await fillFrom.fill('English (en)');

    /**
     * Verify the form is now filled with the English content but the relation should not be there because it doesn't exist in Spanish locale
     */
    await expect(entry.textFieldAt('title')).toHaveValue('UK Shop');
    // Check that the product relation is not in the page
    await expect(entry.relation(JERSEY)).toBeHidden();

    /**
     * Second case: the relation is retrieved when it exists in the requested locale
     */

    /**
     * Create Spanish locale entry for a product
     */
    await navigation.contentManagerLink('Products').click();
    await new ConfirmDialog(page).confirm();
    await list.selectLocale('English (en)');
    await list.openEntry(JERSEY);
    await entry.waitFor(JERSEY);
    await entry.switchLocale('Spanish (es)');
    await entry.waitFor('Untitled');
    await fillFrom.fill('English (en)');
    /** Publish the document */
    await entry.publishAndWait();
    await list.open('Products');
    await list.selectLocale('English (en)');

    /**
     * Navigate to Shop single type
     */
    await navigation.openContentManager('Shop');
    await entry.waitFor('UK Shop');

    /**
     * Switch to Spanish locale to create a new locale entry (empty form)
     */
    await entry.switchLocale('Spanish (es)');
    await entry.waitFor('Shop');

    /**
     * Open "More document actions" and click "Fill in from another locale"
     */
    await fillFrom.fill('English (en)');

    /**
     * Verify the form is now filled with the English content and now the relation should be there
     */
    await expect(entry.textFieldAt('title')).toHaveValue('UK Shop');
    // Check that the product relation is in the page
    await expect(entry.relation(JERSEY)).toBeVisible();

    /**
     * Third case: fill from another locale should retrieve non localized relations
     */
    await navigation.contentManagerLink('Article').click();
    await new ConfirmDialog(page).confirm();
    await list.selectLocale('English (en)');
    await list.openEntry('West Ham post match analysis');
    await entry.waitFor('West Ham post match analysis');

    await entry.switchLocale('Spanish (es)');
    await entry.waitFor('Untitled');
    await fillFrom.fill('English (en)');

    /** We check that the relation is there after using the fill from another locale feature */
    await expect(entry.relation('Coach Beard')).toBeVisible();
  });
});
