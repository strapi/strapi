import { BASE_SEED, expect, test } from '../../fixtures';
import { BulkLocaleDialog, EditViewPage, ListViewPage, localeUrl } from '../../pages';

const ARTICLE = 'Why I prefer football over soccer';
const ARTICLE_ES = 'Por qué prefiero el fútbol al fútbol';

// The two tests that add a field with the Content-Type Builder stay in the legacy
// tests/e2e/tests/i18n/editview.spec.ts: this suite can't change the schema yet. The legacy file
// also had copies of the create-edit and permissions tests: they live in
// create-edit.ui-test.ts and permissions.ui-test.ts only.
test.describe('Edit view', () => {
  // Each test adds a locale to a base seed article and publishes it.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ uid }) => uid === 'api::article.article')).toBe(true);
    await page.goto('/admin');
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
    await expect(page).toHaveURL(localeUrl('es'));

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
    await expect(page).toHaveURL(localeUrl('es'));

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
