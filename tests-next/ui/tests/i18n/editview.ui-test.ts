import { BASE_SEED, expect, test } from '../../fixtures';
import { BulkLocaleDialog, EditViewPage, ListViewPage, RolePage, RolesPage } from '../../pages';
import { Navigation } from '../../components';

const PRODUCTS_URL = /\/admin\/content-manager\/collection-types\/api::product\.product(\?.*)?$/;
const EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::product\.product\/[^/?]+(\?.*)?$/;
const CREATE_URL =
  /\/admin\/content-manager\/collection-types\/api::product\.product\/create(\?.*)?$/;
const ARTICLES_URL = /\/admin\/content-manager\/collection-types\/api::article\.article(\?.*)?$/;
const HOMEPAGE_URL = /\/admin\/content-manager\/single-types\/api::homepage\.homepage(\?.*)?$/;

const JERSEY = 'Nike Mens 23/24 Away Stadium Jersey';
const NAME_ES = 'Camiseta de fuera 23/24 de Nike para hombres';
const ARTICLE = 'Why I prefer football over soccer';
const ARTICLE_ES = 'Por qué prefiero el fútbol al fútbol';

// The two tests that add a field with the Content-Type Builder stay in the legacy
// tests/e2e/tests/i18n/editview.spec.ts: this suite can't change the schema yet (CMS-1978).
test.describe('Edit view', () => {
  // Every test writes to the base seed's entries, the Editor role or creates entries.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'product-away-jersey')).toBe(true);
    await page.goto('/admin');
  });

  test('As a user I want to create a brand new document in the non-default locale', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    /**
     * Navigate to our products list-view
     */
    await list.open('Products');

    /**
     * Assert we're on the english locale and our document exists
     */
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.row(JERSEY)).toBeVisible();

    /**
     * Swap to es locale to create a new document
     */
    await list.selectLocale('Spanish (es)');
    await expect(list.emptyState).toBeVisible();

    /**
     * So now we're going to create a document.
     */
    await list.createEntry();
    await expect(page).toHaveURL(CREATE_URL);
    await entry.waitFor('Create an entry');
    await expect(entry.locales).toHaveText('Spanish (es)');
    expect(entry.locale()).toEqual('es');
    await entry.textField('name').fill(NAME_ES);

    /**
     * Verify the UID works as expected
     */
    await expect
      .poll(async () => {
        const requestPromise = page.waitForRequest('**/content-manager/uid/generate?locale=es');
        await entry.regenerateButton.click();
        const req = await requestPromise;
        return req.postDataJSON();
      })
      .toMatchObject({
        contentTypeUID: 'api::product.product',
        data: {
          id: '',
          isAvailable: true,
          name: NAME_ES,
          slug: 'product',
        },
        field: 'slug',
      });
    await expect(entry.textField('slug')).toHaveValue(
      'camiseta-de-fuera-23-24-de-nike-para-hombres'
    );

    /**
     * Publish the document
     */
    await entry.publishAndWait();

    /**
     * Now we'll go back to the list view to ensure the content has been updated
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);
    await expect(list.locales).toHaveText('Spanish (es)');
    await expect(list.row(NAME_ES)).toBeVisible();

    /**
     * Now we'll go back to the edit view to swap back to the en locale to ensure
     * these updates were made on a different document
     */
    await list.openEntry(NAME_ES);
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(NAME_ES);
    await entry.switchLocale('English (en)');
    await entry.waitFor('Untitled');
  });

  test('As a user I want to add a locale entry to an existing document', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    /**
     * Navigate to our products list-view where there will be one document already made in the `en` locale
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
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY);
    await entry.switchLocale('Spanish (es)');

    /**
     * Now we should be on a new document in the `es` locale
     */
    await entry.waitFor('Untitled');
    expect(entry.locale()).toEqual('es');

    await entry.textField('name').fill(NAME_ES);

    /**
     * Verify the UID works as expected: the request of the Regenerate button carries the
     * document's id and the new name.
     */
    const regenerateBodies: Array<Record<string, unknown>> = [];
    page.on('request', (request) => {
      if (!request.url().includes('/content-manager/uid/generate?locale=es')) {
        return;
      }
      const body = request.postDataJSON();
      if (body?.data?.name === NAME_ES) {
        regenerateBodies.push(body);
      }
    });

    await expect
      .poll(async () => {
        if (regenerateBodies.length === 0) {
          await entry.regenerateButton.click();
        }
        return regenerateBodies.length;
      })
      .toBeGreaterThan(0);

    expect(regenerateBodies[0]).toMatchObject({
      contentTypeUID: 'api::product.product',
      data: {
        id: expect.any(String),
        name: NAME_ES,
        slug: 'product',
      },
      field: 'slug',
    });

    await expect(entry.textField('slug')).toHaveValue(
      'camiseta-de-fuera-23-24-de-nike-para-hombres'
    );

    /**
     * Publish the document
     */
    await entry.publishAndWait();

    /**
     * Now we'll go back to the list view to ensure the content has been updated
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);
    await expect(list.locales).toHaveText('Spanish (es)');
    await expect(list.row(NAME_ES)).toBeVisible();

    /**
     * Now we'll go back to the edit view to swap back to the en locale to ensure
     * these updates were made on the same document
     */
    await list.openEntry(NAME_ES);
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(NAME_ES);
    await entry.switchLocale('English (en)');
    await entry.waitFor(JERSEY);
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
    await roles.openRole('Editor');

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
    await list.open('Article');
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

  test('As a user I want to publish multiple locales of my document', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const dialog = new BulkLocaleDialog(page, 'Publish');

    /**
     * Navigate to our articles list-view where there will be one document already made in the `en` locale
     */
    await list.open('Article');

    /**
     * Assert we're on the english locale and our document exists
     */
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.row(ARTICLE)).toBeVisible();
    await list.openEntry(ARTICLE);

    /**
     * Create a new spanish draft article
     */
    await entry.waitFor(ARTICLE);
    await entry.switchLocale('Spanish (es)');

    /**
     * Now we should be on a new document in the `es` locale
     */
    await entry.waitFor('Untitled');
    expect(entry.locale()).toEqual('es');

    await entry.textField('title').fill(ARTICLE_ES);

    /**
     * Save the spanish draft
     */
    await entry.saveAndWait();

    /**
     * Open the bulk locale publish modal
     */
    await entry.openDocumentAction('Publish multiple locales');

    // Select all locales, assert there are 2 drafts ready to publish and publish them
    await dialog.selectAll.click();

    await expect(dialog.text('2 entries ready to publish')).toBeVisible();
    await dialog.submitButton.click();

    // Assert that all locales are now published
    await expect(dialog.statusCells('Already Published')).toHaveCount(2);

    await expect(dialog.submitButton).toBeDisabled();
  });

  test('As a user I want to unpublish multiple locales of my document', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const dialog = new BulkLocaleDialog(page, 'Unpublish');

    /**
     * Navigate to our articles list-view where there will be one document already made in the `en` locale
     */
    await list.open('Article');

    /**
     * Assert we're on the english locale and our document exists
     */
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.row(ARTICLE)).toBeVisible();
    await list.openEntry(ARTICLE);

    /**
     * Create a new spanish draft article
     */
    await entry.waitFor(ARTICLE);

    /**
     * Publish the english article
     */
    await entry.publishAndWait();

    await entry.switchLocale('Spanish (es)');

    /**
     * Now we should be on a new document in the `es` locale
     */
    await entry.waitFor('Untitled');
    expect(entry.locale()).toEqual('es');

    await entry.textField('title').fill(ARTICLE_ES);

    /**
     * Save the spanish draft
     */
    await entry.saveAndWait();

    /**
     * Publish the spanish article
     */
    await entry.publishAndWait();

    /**
     * Open the bulk locale unpublish modal
     */
    await entry.openDocumentAction('Unpublish multiple locales');

    // Select all locales, assert there are 2 entries ready to unpublish and unpublish them
    await dialog.selectAll.click();

    /**
     * Unpublish the articles
     */
    await expect(dialog.statusCells('Ready to unpublish')).toHaveCount(2);
    await dialog.submitButton.click();

    // Assert that all locales are now unpublished
    await expect(dialog.statusCells('Draft')).toHaveCount(2);

    await expect(dialog.submitButton).toBeDisabled();
  });
});
