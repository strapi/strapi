import { BASE_SEED, CREDENTIALS, expect, test } from '../../fixtures';
import { ConfirmDialog, Notifications } from '../../components';
import { EditViewPage, HomePage, ListViewPage, PreviewPage } from '../../pages';

const WEST_HAM = 'West Ham post match analysis';

/*
 * The app's preview config is the legacy app's (`setup/server/preview.js`): every content type but
 * Product has a preview URL. West Ham post match analysis relates to Coach Beard, a draft, so
 * publishing it asks for a confirmation.
 *
 * `Preview`: `@smoke`, these tests ran in both editions, and run in EE too. `Advanced Preview`: EE
 * only, with the `cms-advanced-preview` license feature. The EE runs of this suite check the
 * license offline, so a gold license has it (see License in the ui README).
 */

// The legacy specs reset before each test: tests publish and edit the article.
const useSeededArticles = () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    // Using `seeded` seeds the plan, again after each reset.
    expect(seeded.entries).not.toHaveLength(0);
    await new HomePage(page).goto(CREDENTIALS.admin.firstname);
  });
};

test.describe('Preview', { tag: '@smoke' }, () => {
  useSeededArticles();

  test('Preview button should appear for configured content types', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const preview = new PreviewPage(page);

    // Open an edit view for a content type that has preview
    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);

    // Check that preview opens in its own page
    await preview.open();
    // Draft status is visible
    await expect(preview.status('draft')).toBeVisible();
    await expect(preview.heading(WEST_HAM)).toBeVisible();

    // Copies the link of the page
    await expect(preview.copyLinkButton).toBeVisible();
    await preview.copyLink();

    // Should go back to the edit view on close
    await preview.close();
    const titleInput = entry.textField('title');
    await expect(titleInput).toBeVisible();

    // Preview link should be disabled when there are unsaved changes
    await titleInput.fill('New title');
    await expect(preview.openLink).toBeDisabled();
    await preview.hoverDisabledOpenLink();
    await expect(preview.tooltip('Please save to open the preview')).toBeVisible();
  });

  test('Preview button should not appear for content types without preview config', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const preview = new PreviewPage(page);

    // Open an edit view for a content type that does not have preview
    await list.open('Products');
    // The edit view asks for the entry's preview URL: the handler gives none for Product (204).
    // The link would only render after that answer, so the absence alone proves nothing.
    const previewUrl = preview.previewUrlResponse('api::product.product');
    await list.openEntry('Nike Mens 23/24 Away Stadium Jersey');
    await entry.waitFor('Nike Mens 23/24 Away Stadium Jersey');
    expect((await previewUrl).status()).toBe(204);

    await expect(preview.openLink).not.toBeVisible();
  });

  test('Tabs for Draft and Publish should be visible for content type with D&P enabled', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const preview = new PreviewPage(page);

    // Navigate to the Content Manager and open the edit view of a content type with D&P enabled
    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);

    // Check that preview opens in its own page
    await preview.open();
    // Draft status is visible
    await expect(preview.status('draft')).toBeVisible();
    await expect(preview.heading(WEST_HAM)).toBeVisible();

    // Verify that Draft and Publish tabs are visible
    await expect(preview.draftTab).toBeVisible();
    await expect(preview.publishedTab).toBeVisible();

    // Expect the published tab to be disabled (since the document is in draft status)
    await expect(preview.publishedTab).toBeDisabled();
  });

  test('Iframe should be present and load the correct URL', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const preview = new PreviewPage(page);

    // Open an edit view for a content type that has preview
    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);

    // Publish the document
    await entry.publishWithDraftRelations();

    // Check that preview opens in its own page
    await preview.open();

    // Check if the iframe is present, and loading the correct URL
    await expect(preview.iframe).toHaveAttribute(
      'src',
      /\/preview\/api::article\.article\/.+\/en\/draft$/
    );

    // Navigate to the published tab
    await preview.selectTab(preview.publishedTab);

    await expect(preview.iframe).toHaveAttribute(
      'src',
      /\/preview\/api::article\.article\/.+\/en\/published$/
    );
  });

  test('Publishing from preview with conditional fields should not trigger validation errors', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const preview = new PreviewPage(page);

    // Navigate to an existing article
    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);

    // Open the preview page
    await preview.open();

    // Try to publish - should work without conditional field validation errors
    await expect(preview.publishButton).toBeEnabled();
    await preview.publish();

    // Verify publication succeeded and no error notifications appeared
    await expect(preview.status(/published/i)).toBeVisible();

    // Check that no validation error toast appeared
    await expect(
      new Notifications(page).get('There are validation errors in your document')
    ).not.toBeVisible();
  });
});

test.describe('Advanced Preview', { tag: '@ee' }, () => {
  test.use({ requires: { ee: ['cms-advanced-preview'] } });
  useSeededArticles();

  test('I can edit the form to save the document as draft, modified, or published', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const preview = new PreviewPage(page);
    const titleBox = entry.textField('title');

    // Open an edit view for a content type that has preview
    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);

    // Open the preview page
    await preview.open();

    // Confirm initial state
    await expect(titleBox).toHaveValue(/west ham post match/i);
    await expect(preview.status('draft')).toBeVisible();
    await expect(preview.draftTab).toHaveAttribute('aria-selected', 'true');
    await expect(preview.draftTab).toBeEnabled();
    await expect(preview.publishedTab).toHaveAttribute('aria-selected', 'false');
    await expect(preview.publishedTab).toBeDisabled();

    // Update and save
    await titleBox.fill('West Ham pre match pep talk');
    await expect(entry.saveButton).toBeEnabled();
    await entry.saveAndWait();
    await expect(titleBox).toHaveValue(/west ham pre match pep talk/i);
    await expect(preview.status('draft')).toBeVisible();

    // Publish
    await expect(preview.publishButton).toBeEnabled();
    await preview.publish();
    await expect(titleBox).toHaveValue(/west ham pre match pep talk/i);
    await expect(preview.status(/published/i)).toBeVisible();
    await expect(preview.publishedTab).toBeEnabled();
    await preview.selectTab(preview.publishedTab);
    await expect(titleBox).toBeDisabled();

    // Modify
    await preview.selectTab(preview.draftTab);
    await titleBox.fill('West Ham pre match jokes');
    await expect(entry.saveButton).toBeEnabled();
    await entry.saveAndWait();
    await expect(titleBox).toHaveValue(/west ham pre match jokes/i);
    await expect(preview.status(/modified/i)).toBeVisible();

    // Edit form again and try switching tab without saving
    await titleBox.fill('West Ham pre match jokes and banter');
    await preview.publishedTab.click();
    const confirmationDialog = new ConfirmDialog(page);
    await expect(confirmationDialog.root).toBeVisible();
    await confirmationDialog.cancel();
  });
});
