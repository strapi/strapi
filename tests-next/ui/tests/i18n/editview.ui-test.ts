import { BASE_SEED, expect, test } from '../../fixtures';
import { ConfirmDialog } from '../../components';
import {
  BulkLocaleDialog,
  ContentTypeBuilderPage,
  EditViewPage,
  ListViewPage,
  localeUrl,
} from '../../pages';

const ARTICLE = 'Why I prefer football over soccer';
const ARTICLE_ES = 'Por qué prefiero el fútbol al fútbol';

// The legacy file also had copies of the create-edit and permissions tests: they live in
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

test.describe('Edit view non-localized fields', () => {
  // The beforeAll adds a field in the Content-Type Builder: the next file gets the app back.
  test.use({ seedPlan: BASE_SEED, changesSchema: true });

  test.beforeAll(async ({ browser, storageStates }) => {
    const context = await browser.newContext({ storageState: storageStates.admin });
    const page = await context.newPage();
    const builder = new ContentTypeBuilderPage(page);

    await page.goto('/admin');
    await builder.open('Products');
    await builder.addField('Text');
    await builder.fieldDialog.name.fill('nonTranslatableField');
    await builder.fieldDialog.tab('Advanced settings').click();
    await builder.fieldDialog.checkbox('Enable localization for this field').click();
    await builder.fieldDialog.finish();
    await builder.save();

    await context.close();
  });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.locales.some(({ code }) => code === 'fr')).toBe(true);
    await page.goto('/admin');
  });

  test('As a user I want to see non translatable fields pre-filled when creating a new locale of a document', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await list.open('Products');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Translatable name (only for this locale)');
    await entry.textField('nonTranslatableField').fill('Non translatable value (for all locales)');
    await entry.saveAndWait();

    await entry.switchLocale('French (fr)');

    await expect(entry.textField('nonTranslatableField')).toHaveValue(
      'Non translatable value (for all locales)'
    );
    await expect(entry.textField('name')).toHaveValue('');
    await entry.saveAndWait();
  });

  /**
   * Regression test: Non-localized fields should stay pre-filled when switching between locale drafts,
   * even if the draft is unsaved. Previously, switching back to a cached unsaved locale would clear
   * non-localized values due to the prefill logic only running once.
   */
  test('non-localized fields remain pre-filled when revisiting an unsaved locale draft', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await list.open('Products');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Revisit product');
    await entry.textField('nonTranslatableField').fill('Shared across locales');
    await entry.saveAndWait();

    await entry.switchLocale('French (fr)');
    await expect(entry.textField('nonTranslatableField')).toHaveValue('Shared across locales');
    await expect(entry.textField('name')).toHaveValue('');

    // The French draft isn't saved: leaving it asks for a confirmation.
    await entry.locales.click();
    await entry.localeOption('English (en)').click();
    await new ConfirmDialog(page).confirm();
    await expect(entry.textField('name')).toHaveValue('Revisit product');

    // Previously this would fail—field would be empty because prefill effect didn't rerun
    await entry.switchLocale('French (fr)');
    await expect(entry.textField('nonTranslatableField')).toHaveValue('Shared across locales');
    await expect(entry.textField('name')).toHaveValue('');
  });
});
