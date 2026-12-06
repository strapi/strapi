// These 2 tests stay in the legacy suite: they add a field with the Content-Type Builder, which
// restarts the server, and the ui suite can't change the schema yet. The other tests of this file
// moved to tests-next/ui/tests/i18n/editview.ui-test.ts. The Content-Type Builder migration will
// move these.
import { test, expect } from '../../../fixtures';

import { resetDatabaseAndImportDataFromPath } from '../../../utils/dts-import';
import { resetFiles } from '../../../utils/file-reset';
import { loginWithApi } from '../../../utils/login';
import { findAndClose, navToHeader } from '../../../utils/shared';
import { waitForRestart } from '../../../utils/restart';

test.describe('Edit view non-localized fields', () => {
  test.describe.configure({ timeout: 500000 });

  test.beforeAll(async ({ browser }) => {
    await resetFiles();

    const baseURL = test.info().project.use.baseURL!;
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();

    await resetDatabaseAndImportDataFromPath('with-admin');
    await loginWithApi({ page });
    await page.goto('/admin');

    await navToHeader(page, ['Content-Type Builder', 'Products'], 'Products');
    await page.getByRole('button', { name: /add another field to this collection type/i }).click();
    await page
      .getByRole('button', { name: 'Text Small or long text like title or description' })
      .click();
    await page.getByLabel('Name', { exact: true }).fill('nonTranslatableField');
    await page.getByRole('tab', { name: 'Advanced settings' }).click();
    await page.getByLabel('Enable localization for this').click();
    await page.getByRole('button', { name: 'Finish' }).click();
    await page.getByRole('button', { name: 'Save' }).click();
    await waitForRestart(page);

    await context.close();
  });

  test.afterAll(async () => {
    await resetFiles();
  });

  test.beforeEach(async ({ page }) => {
    await loginWithApi({ page });
    await page.goto('/admin');
  });

  test('As a user I want to see non translatable fields pre-filled when creating a new locale of a document', async ({
    page,
  }) => {
    await navToHeader(page, ['Content Manager', 'Products'], 'Products');
    await page.getByRole('link', { name: 'Create new entry' }).first().click();
    await page.getByLabel('name').fill('Translatable name (only for this locale)');
    await page.getByLabel('nonTranslatableField').fill('Non translatable value (for all locales)');
    await page.getByRole('button', { name: 'Save' }).click();
    await findAndClose(page, 'Saved Document');

    await page.getByRole('combobox', { name: 'Locales' }).click();
    await page.getByRole('option', { name: 'French (fr)' }).click();

    await expect(page.getByLabel('nonTranslatableField')).toHaveValue(
      'Non translatable value (for all locales)'
    );
    await expect(page.getByLabel('name')).toHaveValue('');
    await page.getByRole('button', { name: 'Save' }).click();
    await findAndClose(page, 'Saved Document');
  });

  /**
   * Regression test: Non-localized fields should stay pre-filled when switching between locale drafts,
   * even if the draft is unsaved. Previously, switching back to a cached unsaved locale would clear
   * non-localized values due to the prefill logic only running once.
   */
  test('non-localized fields remain pre-filled when revisiting an unsaved locale draft', async ({
    page,
  }) => {
    await navToHeader(page, ['Content Manager', 'Products'], 'Products');
    await page.getByRole('link', { name: 'Create new entry' }).first().click();
    await page.getByLabel('name').fill('Revisit product');
    await page.getByLabel('nonTranslatableField').fill('Shared across locales');
    await page.getByRole('button', { name: 'Save' }).click();
    await findAndClose(page, 'Saved Document');

    await page.getByRole('combobox', { name: 'Locales' }).click();
    await page.getByRole('option', { name: 'French (fr)' }).click();
    await expect(page.getByLabel('nonTranslatableField')).toHaveValue('Shared across locales');
    await expect(page.getByLabel('name')).toHaveValue('');

    await page.getByRole('combobox', { name: 'Locales' }).click();
    await page.getByRole('option', { name: 'English (en)' }).click();
    await page
      .getByRole('alertdialog', { name: 'Confirmation' })
      .getByRole('button', { name: 'Confirm' })
      .click();
    await expect(page.getByLabel('name')).toHaveValue('Revisit product');

    // Previously this would fail—field would be empty because prefill effect didn't rerun
    await page.getByRole('combobox', { name: 'Locales' }).click();
    await page.getByRole('option', { name: 'French (fr)' }).click();
    await expect(page.getByLabel('nonTranslatableField')).toHaveValue('Shared across locales');
    await expect(page.getByLabel('name')).toHaveValue('');
  });
});
