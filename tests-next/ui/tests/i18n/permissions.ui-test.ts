import { expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage, RolePage, RolesPage } from '../../pages';
import { Navigation } from '../../components';

const ARTICLES_URL = /\/admin\/content-manager\/collection-types\/api::article\.article(\?.*)?$/;
const HOMEPAGE_URL = /\/admin\/content-manager\/single-types\/api::homepage\.homepage(\?.*)?$/;

test.describe('Locale Permissions', () => {
  // The legacy spec imported with-admin for its locales: the base seed's are enough, its entries
  // aren't used. The first test changes the Editor role, the second creates entries.
  test.use({
    seedPlan: {
      locales: [
        { code: 'fr', name: 'French (fr)' },
        { code: 'de', name: 'German (de)' },
        { code: 'es', name: 'Spanish (es)' },
      ],
    },
    resetScope: 'test',
  });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.locales.map(({ code }) => code)).toEqual(['fr', 'de', 'es']);
    await page.goto('/admin');
  });

  test("As a user I should not be able to create a document in a locale I don't have permissions for", async ({
    browser,
    page,
    storageStates,
  }) => {
    const roles = new RolesPage(page);
    const role = new RolePage(page);

    /**
     * Navigate to settings and roles & modify editor permissions
     */
    await roles.open();
    await expect(roles.row('Editor')).toBeVisible();
    await roles.openRole('Editor');
    await expect(role.editHeading).toBeVisible();

    /**
     * Set permissions for English (en) locale
     */
    await role.openSubject('Article');
    await role.allLocalePermissions('English (en)').check();

    /**
     * Set permissions for French (fr) locale. Editors can now do everything BUT
     * create french content
     */
    await role.allLocalePermissions('French (fr)').check();
    await role.localePermission('fr', 'Create').uncheck();
    await role.save();

    /**
     * Log in as the editor: the Editor role user, in a context of its own
     */
    const context = await browser.newContext({ storageState: storageStates.editor });
    const editorPage = await context.newPage();
    const list = new ListViewPage(editorPage);
    const entry = new EditViewPage(editorPage);
    await editorPage.goto('/admin');

    /**
     * Verify permissions
     */
    await new Navigation(editorPage).mainLink('Content Manager').click();
    await expect(editorPage).toHaveURL(ARTICLES_URL);
    await expect(list.locales).toHaveText('English (en)');

    /**
     * Verify we can create a new entry in the english locale as expected
     */
    await list.createEntry();
    await entry.textField('title').fill('the richmond way');
    await entry.saveAndWait();

    /**
     * Verify we cannot create a new entry in the french locale as editors do
     * not have the right permissions
     */
    await entry.locales.click();
    await expect(entry.createLocaleOption('French (fr)')).toBeDisabled();

    await context.close();
  });

  test('As a user I should be able to delete a locale of a single type and collection type', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    /**
     * Navigate to our articles list-view and create a new entry
     */
    await new Navigation(page).mainLink('Content Manager').click();
    await expect(page).toHaveURL(ARTICLES_URL);
    await list.createEntry();
    await entry.textField('title').fill('trent crimm');
    await entry.saveAndWait();

    /**
     * Create a Spanish (es) locale for the entry
     */
    await entry.switchLocale('Spanish (es)');
    await entry.textField('title').fill('dani rojas');
    await entry.saveAndWait();

    /**
     * Delete the Spanish (es) locale entry
     */
    await entry.deleteLocale('Spanish (es)');

    /**
     * Navigate to our homepage single-type and create a new entry
     */
    await new Navigation(page).openContentManager('Homepage');
    await expect(page).toHaveURL(HOMEPAGE_URL);
    await entry.textField('title').fill('football is life');
    await entry.saveAndWait();

    /**
     * Create a Spanish (es) locale for the homepage entry
     */
    await entry.switchLocale('Spanish (es)');
    await entry.textField('title').fill('el fútbol también es muerte.');
    await entry.saveAndWait();

    /**
     * Delete the Spanish (es) locale homepage entry
     */
    await entry.deleteLocale('Spanish (es)');
  });
});
