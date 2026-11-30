import { BASE_SEED, expect, test } from '../../fixtures';
import { Navigation, Notifications } from '../../components';
import { EditViewPage, InternationalizationPage, ListViewPage } from '../../pages';

const LOCALES = ['English (en)', 'French (fr)', 'German (de)', 'Spanish (es)'];

test.describe('Settings', () => {
  // Each test adds, deletes or renames a locale.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.locales.map(({ code }) => code)).toEqual(['fr', 'de', 'es']);
    await page.goto('/admin');
  });

  // Runs in both editions (`@smoke`: EE runs replay it), with a step for each.
  test(
    'As a user I want to create a locale and then create an entry in that locale',
    { tag: '@smoke' },
    async ({ page, features }) => {
      const settings = new InternationalizationPage(page);
      const entry = new EditViewPage(page);

      /**
       * Get to the settings page
       */
      await settings.open();

      /**
       * Assert that the page has the expected elements & data, the locales installed in the test-app.
       */
      await expect(settings.rows).toHaveCount(5);
      for (const locale of LOCALES) {
        await expect(settings.cell(locale)).toBeVisible();
      }

      /**
       * Add a new locale to the current list.
       */
      await settings.addLocale('I', 'Italian (it)');
      await new Notifications(page).dismiss('Locale successfully added');

      /**
       * Next, we'll navigate to our shop single type & add the a localised version of this document.
       */
      await new Navigation(page).openContentManager('Shop');
      await entry.waitFor('UK Shop');
      await entry.locales.click();
      await expect(entry.localeOptions).toHaveCount(5);
      for (const locale of [...LOCALES, 'Italian (it)']) {
        await expect(entry.localeOption(locale)).toBeVisible();
      }
      await entry.localeOption('Italian (it)').click();
      await entry.waitFor('Shop');

      /**
       * Because this is technically a new entry, we should assert that the document panel actions are disabled.
       */
      await expect(entry.publishButton).toBeDisabled();
      await expect(entry.saveButton).toBeDisabled();

      if (features.edition === 'ee') {
        // Assert the menu state for enterprise edition
        await expect(entry.documentActionsButton).toBeEnabled();
        await entry.documentActionsButton.click();
        await expect(entry.documentAction('Add to release')).toBeEnabled();
        await expect(entry.documentAction('Unpublish')).toBeDisabled();
        await expect(entry.documentAction('Discard changes')).toBeDisabled();
        await page.keyboard.press('Escape');
      } else {
        // Otherwise, for community edition, the menu should be disabled
        await expect(entry.documentActionsButton).toBeDisabled();
      }

      /**
       * Assert the document header actions action are enabled
       */
      await entry.headerActionsButton.click();
      await expect(entry.headerAction('Edit the model')).toBeEnabled();
      await expect(entry.headerAction('Configure the view')).toBeEnabled();
      await expect(entry.headerAction('Delete entry (Italian (it))')).toBeDisabled();
      await expect(entry.headerAction('Delete entry')).toBeEnabled();
      await page.keyboard.press('Escape');

      /**
       * Now we create it.
       */
      await entry.textFieldAt('title').fill('Negozio sportivo');
      await entry.button('No entry yet. Click to add one.').click();
      await entry.textFieldAt('seo.title').fill('Negozio sportivo');
      await entry.checkbox('indexable').click();

      /**
       * Try to publish. It should fail because content has a min: 2 constraint
       * Then it should display the "missing component" validation error (as a button)
       */
      await entry.publishButton.click();

      /**
       * Create the missing components in the "content" dynamic zone.
       */
      await entry.button('There are 2 missing components').click();
      // Click the button in the DZ component picker
      await entry.button('Product carousel').click();
      // Click the DZ component toggle button
      await entry.button('Product carousel').click();

      await entry.componentTextField(/Product carousel/, 'title').fill('Magliette');
      await entry.button('There is 1 missing component').click();
      await entry.button('Hero Image').click();
      await expect(entry.text('content (2)', { exact: false })).toBeVisible();

      /**
       * Successfully publish the entry once the data is valid.
       */
      await entry.publishAndWait();
    }
  );

  test('As a user I want to delete an existing locale and have the content deleted as well', async ({
    page,
  }) => {
    const settings = new InternationalizationPage(page);
    const list = new ListViewPage(page);

    /**
     * Go to the list view first to assert the current state of the data.
     * We'll assert that the default locale is "English (en)" and that we have 2 entries.
     * and that all the expected locales exist in the select dropdown.
     */
    await list.open('Article');
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.rows).toHaveCount(3);
    await list.locales.click();
    for (const locale of LOCALES) {
      await expect(list.localeOption(locale)).toBeVisible();
    }
    await page.keyboard.press('Escape');

    /**
     * Next, we'll delete the french locale
     */
    await settings.open();
    await settings.deleteLocale('French (fr)');
    await new Notifications(page).dismiss('Locale successfully deleted');

    /**
     * Finally, go back to the list view, the english articles should be there,
     * but we should not see the french locale option anymore.
     */
    await list.open('Article');
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.rows).toHaveCount(3);
    await list.locales.click();
    for (const locale of LOCALES) {
      if (locale !== 'French (fr)') {
        await expect(list.localeOption(locale)).toBeVisible();
      } else {
        await expect(list.localeOption(locale)).toBeHidden();
      }
    }
  });

  test('As a user I want to update a locale and have the changes reflected across my application', async ({
    page,
  }) => {
    const settings = new InternationalizationPage(page);
    const list = new ListViewPage(page);

    /**
     * Go to the list view first to assert the current state of the data.
     */
    await list.open('Products');
    await expect(list.locales).toHaveText('English (en)');
    await list.locales.click();
    for (const locale of LOCALES) {
      await expect(list.localeOption(locale)).toBeVisible();
    }
    await page.keyboard.press('Escape');

    /**
     * Next, change the display name of our default locale – "English (en)" to "UK English"
     */
    await settings.open();
    await settings.rename('English (en)', 'UK English');
    await new Notifications(page).dismiss('Locale successfully edited');

    /**
     * Lets go back to the list view and assert that the changes are reflected.
     */
    await list.open('Products');
    /**
     * It is 4 because it contains also the header row
     */
    await expect(list.rows).toHaveCount(4);
    await expect(list.locales).toHaveText('UK English');
    await list.locales.click();
    for (const locale of ['UK English', ...LOCALES].filter((locale) => locale !== 'English (en)')) {
      await expect(list.localeOption(locale)).toBeVisible();
    }
  });
});
