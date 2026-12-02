import { type Page } from '@playwright/test';
import { test, expect } from '../../../fixtures';
import { loginWithApi } from '../../../utils/login';
import { resetDatabaseAndImportDataFromPath } from '../../../utils/dts-import';
import {
  clickAndWait,
  describeOnCondition,
  publishAndConfirmDraftRelations,
} from '../../../utils/shared';
import { resetFiles } from '../../../utils/file-reset';

/*
 * The other preview tests moved to tests-next/ui/tests/content-manager/preview.ui-test.ts. Advanced
 * preview stays here until the EE runs of the ui suite have the `cms-advanced-preview` license
 * feature: they check the license online, and its feature list doesn't have it. This job keeps the
 * license offline, which gives the default features.
 */

const edition = process.env.STRAPI_DISABLE_EE === 'true' ? 'CE' : 'EE';

/**
 * Opens the preview page from the currently open edit view — deterministically.
 *
 * "Open preview" triggers a client-side navigation, and the side panel
 * re-renders while the document queries settle: a click can land on a link
 * node that is replaced before the event dispatches, silently doing nothing
 * (observed on Firefox in CI). The old follow-up assertions ("Draft" text and
 * the document heading) did not catch this because the edit view displays the
 * same texts, so the tests only failed later on a preview-only element.
 *
 * Retry the click until the preview route is actually reached, then let the
 * page settle.
 */
const openPreview = async (page: Page) => {
  await expect(async () => {
    if (!/\/preview($|\?)/.test(page.url())) {
      await page.getByRole('link', { name: /open preview/i }).click();
    }
    await page.waitForURL(/\/preview($|\?)/, { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
};

// TODO: add license check in condition
describeOnCondition(edition === 'EE')('Advanced Preview', () => {
  test.beforeEach(async ({ page }) => {
    await resetDatabaseAndImportDataFromPath('with-admin', (cts) => cts, {
      coreStore: false,
    });
    await resetFiles();
    await loginWithApi({ page });
    await page.goto('/admin');
    await page.waitForURL('/admin');
  });

  test('I can edit the form to save the document as draft, modified, or published', async ({
    page,
  }) => {
    // Open an edit view for a content type that has preview
    await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
    await clickAndWait(page, page.getByRole('link', { name: 'Article' }));
    await clickAndWait(page, page.getByRole('gridcell', { name: /west ham post match/i }));

    // Open the preview page
    await openPreview(page);

    const titleBox = page.getByRole('textbox', { name: 'title' });
    const saveButton = page.getByRole('button', { name: /save/i });
    const publishButton = page.getByRole('button', { name: /publish/i });
    const draftTab = page.getByRole('tab', { name: /^Draft$/ });
    const publishedTab = page.getByRole('tab', { name: /^Published$/ });

    // Confirm initial state
    await expect(titleBox).toHaveValue(/west ham post match/i);
    await expect(page.getByRole('status', { name: /draft/i }).first()).toBeVisible();
    await expect(draftTab).toHaveAttribute('aria-selected', 'true');
    await expect(draftTab).toBeEnabled();
    await expect(publishedTab).toHaveAttribute('aria-selected', 'false');
    await expect(publishedTab).toBeDisabled();

    // Update and save
    await titleBox.fill('West Ham pre match pep talk');
    await expect(saveButton).toBeEnabled();
    await clickAndWait(page, saveButton);
    await expect(titleBox).toHaveValue(/west ham pre match pep talk/i);
    await expect(page.getByRole('status', { name: /draft/i }).first()).toBeVisible();

    // Publish
    await expect(publishButton).toBeEnabled();
    await publishAndConfirmDraftRelations(page, publishButton);
    await expect(titleBox).toHaveValue(/west ham pre match pep talk/i);
    await expect(page.getByRole('status', { name: /published/i }).first()).toBeVisible();
    await expect(publishedTab).toBeEnabled();
    await clickAndWait(page, publishedTab);
    await expect(titleBox).toBeDisabled();

    // Modify
    await clickAndWait(page, draftTab);
    titleBox.fill('West Ham pre match jokes');
    await expect(saveButton).toBeEnabled();
    await clickAndWait(page, saveButton);
    await expect(titleBox).toHaveValue(/west ham pre match jokes/i);
    await expect(page.getByRole('status', { name: /modified/i }).first()).toBeVisible();

    // Edit form again and try switching tab without saving
    await titleBox.fill('West Ham pre match jokes and banter');
    await clickAndWait(page, publishedTab);
    const confirmationDialog = page.getByRole('alertdialog', { name: 'Confirmation' });
    await expect(confirmationDialog).toBeVisible();
    await confirmationDialog.getByRole('button', { name: /cancel/i }).click();
  });
});
