import type { Page } from '@playwright/test';

import { BASE_SEED, expect, test } from '../../../fixtures';
import { EditViewPage, ListViewPage } from '../../../pages';
import { BlocksField } from '../../../pages/content-manager/blocks-field';
import { ConfirmDialog, Navigation, Notifications } from '../../../components';

test.describe('Edit View', () => {
  // The articles and authors of the base seed, back before each test: each one writes.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'article-west-ham')).toBe(true);
    await page.goto('/admin');
  });

  /** The main navigation's Content Manager link opens the first collection type: Article. */
  const openArticles = async (page: Page) => {
    await new Navigation(page).mainLink('Content Manager').click();
    await expect(new ListViewPage(page).heading('Article')).toBeVisible();
  };

  test.describe('Collection Type', () => {
    const CREATE_URL =
      /\/admin\/content-manager\/collection-types\/api::article.article\/create(\?.*)?/;
    const LIST_URL = /\/admin\/content-manager\/collection-types\/api::article.article(\?.*)?/;

    test('as a user I want to be warned if I try to publish content that has draft relations', async ({
      page,
    }) => {
      const entry = new EditViewPage(page);

      await openArticles(page);
      await new ListViewPage(page).createEntry();

      // Wait for the URL to match the CREATE_URL pattern
      await expect(page).toHaveURL(CREATE_URL);

      // Add a new relation to the entry
      await entry.textField('title').fill('Draft relations warning test');
      await entry.addRelation('authors', 'Coach Beard');
      await expect(entry.saveButton).toBeEnabled();

      const confirmationDialog = entry.confirmationDialog;

      // Attempt to publish the entry
      await entry.publishButton.click();

      // Verify that a warning about a single draft relation is displayed
      await expect(confirmationDialog).toBeVisible();
      await expect(confirmationDialog.getByText(/1 linked entry is still in draft/)).toBeVisible();
      await expect(
        confirmationDialog.getByText(/will appear on the live site once that entry is published/)
      ).toBeVisible();
      await new ConfirmDialog(page).cancel();

      // Save the current state of the entry
      await entry.saveAndWait();

      // Add another relation to the entry
      await entry.addRelation('authors', 'Led Tasso');
      await expect(entry.saveButton).toBeEnabled();
      // Attempt to publish the entry again
      await entry.publishButton.click();

      // Verify that a warning about two draft relations is displayed
      await expect(confirmationDialog).toBeVisible();
      await expect(
        confirmationDialog.getByText(/2 linked entries are still in draft/)
      ).toBeVisible();
      await expect(
        confirmationDialog.getByText(
          /will appear on the live site once those entries are published/
        )
      ).toBeVisible();
      await new ConfirmDialog(page).cancel();

      // Save the current state of the entry
      await entry.saveAndWait();

      // Add another relation to the entry
      await entry.addRelation('authors', 'Ted Lasso');
      await expect(entry.saveButton).toBeEnabled();
      // Attempt to publish the entry again
      await entry.publishButton.click();

      // Verify that a warning about three draft relations is displayed
      await expect(confirmationDialog).toBeVisible();
      await expect(
        confirmationDialog.getByText(/3 linked entries are still in draft/)
      ).toBeVisible();
      await expect(
        confirmationDialog.getByText(
          /will appear on the live site once those entries are published/
        )
      ).toBeVisible();
    });

    test(
      'as a user I want to create and publish a document at the same time, then modify and save that document.',
      { tag: ['@critical', '@smoke'] },
      async ({ page }) => {
        const entry = new EditViewPage(page);
        const list = new ListViewPage(page);

        await openArticles(page);
        await list.createEntry();

        /**
         * Now we're in the edit view.
         */
        await expect(page).toHaveURL(CREATE_URL);

        await expect(entry.heading('Create an entry')).toBeVisible();
        await expect(entry.headerActionsButton).not.toBeDisabled();

        /**
         * There should be two tabs, draft and published.
         * The draft tab should be active by default.
         * The published tab should be disabled.
         */
        await expect(entry.tab('Draft')).toBeVisible();
        await expect(entry.tab('Published')).toBeVisible();
        await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
        await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
        await expect(entry.tab('Draft')).not.toBeDisabled();
        await expect(entry.tab('Published')).toBeDisabled();

        /**
         * Both the publish & save button should be enabled only after we start filling in the form
         * and it should disable itself after we save the entry. The publish button should still be enabled.
         */
        await expect(entry.saveButton).toBeDisabled();
        await expect(entry.publishButton).toBeDisabled();
        await expect(entry.documentActionsButton).toBeDisabled();
        await entry.textField('title').fill('Being from Kansas City');

        await entry.publishAndWait();

        /**
         * When we click publish, we should stay on the draft tab but check the published tab to ensure
         * all the actions are disabled, going back to the draft tab will tell us what actions are then
         * available.
         */
        await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
        await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
        await expect(entry.tab('Published')).toBeEnabled();
        await entry.tab('Published').click();
        await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'false');
        await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'true');
        await expect(entry.saveButton).toBeDisabled();
        await expect(entry.publishButton).toBeDisabled();

        await entry.tab('Draft').click();
        await expect(entry.saveButton).toBeDisabled();
        await expect(entry.publishButton).toBeDisabled();
        await expect(entry.documentActionsButton).not.toBeDisabled();

        await entry.openMenu(entry.documentActionsButton);
        await expect(entry.documentAction('Unpublish')).not.toBeDisabled();
        await expect(entry.documentAction('Discard changes')).toBeDisabled();
        await entry.closeMenu(); // close the menu since we're not actioning on it atm.

        /**
         * Now we go back to the list view to confirm our new entry has been correctly added to the database.
         */
        await new Navigation(page).mainLink('Content Manager').click();
        await expect(page).toHaveURL(LIST_URL);
        await expect(list.row('Being from Kansas City')).toBeVisible();
        await list.openEntry('Being from Kansas City');

        await entry.relationField('authors').click();
        const draft = entry.relationOption('Led Tasso', 'draft');

        await expect(draft).toBeEnabled();
        await draft.click();

        await expect(entry.relation('Led Tasso')).toBeVisible();

        await entry.saveAndWait();

        await expect(entry.documentStatus('modified')).toBeVisible();
      }
    );

    test(
      'as a user I want to create a document, then modify that document',
      { tag: ['@critical', '@smoke'] },
      async ({ page }) => {
        const entry = new EditViewPage(page);
        const list = new ListViewPage(page);
        const title = entry.textField('title');

        await openArticles(page);
        await list.createEntry();

        /**
         * Now we're in the edit view.
         */
        await expect(page).toHaveURL(CREATE_URL);

        await expect(entry.heading('Create an entry')).toBeVisible();
        await expect(entry.headerActionsButton).not.toBeDisabled();

        /**
         * There should be two tabs, draft and published.
         * The draft tab should be active by default.
         * The published tab should be disabled.
         */
        await expect(entry.tab('Draft')).toBeVisible();
        await expect(entry.tab('Published')).toBeVisible();
        await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
        await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
        await expect(entry.tab('Draft')).not.toBeDisabled();
        await expect(entry.tab('Published')).toBeDisabled();

        /**
         * Both the publish & save button should be enabled only after we start filling in the form
         * and it should disable itself after we save the entry. The publish button should still be enabled.
         */
        await expect(entry.saveButton).toBeDisabled();
        await expect(entry.publishButton).toBeDisabled();
        await expect(entry.documentActionsButton).toBeDisabled();
        await title.fill('Being from Kansas City');

        await entry.saveAndWait();

        await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
        await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
        await expect(entry.tab('Draft')).toBeEnabled();
        await expect(entry.tab('Published')).toBeDisabled();

        // the title should update post save because it's the `mainField` of the content-type
        await expect(entry.heading('Being from Kansas City')).toBeVisible();
        await expect(entry.heading('Create an entry')).not.toBeVisible();
        await expect(entry.saveButton).toBeDisabled();
        await expect(entry.publishButton).not.toBeDisabled();

        await title.fill('Being an American');
        await new BlocksField(page, 'content').editor.fill(
          'I miss the denver broncos, now I can only watch it on the evening.'
        );

        await entry.relationField('authors').click();

        const draft = entry.relationOption('Led Tasso', 'draft');

        await expect(draft).toBeEnabled();
        await draft.click();

        await expect(entry.relation('Led Tasso')).toBeVisible();

        await expect(entry.saveButton).not.toBeDisabled();

        await entry.saveAndWait();

        const notifications = new Notifications(page);

        // Check that we can save with keyboard shortcuts
        await title.fill('Being an American...');
        await title.press('Enter');
        await notifications.dismiss('Saved document');

        // Ctrl + Enter saves a draft (without publishing)
        await title.fill('Being an American draft');
        await page.keyboard.press('Control+Enter');
        await notifications.dismiss('Saved document');
        // The document was only saved as a draft, so the published tab stays disabled
        await expect(entry.tab('Published')).toBeDisabled();

        // Ctrl + S is an alias for saving a draft
        await title.fill('Being an American draft via Ctrl+S');
        await page.keyboard.press('Control+s');
        await notifications.dismiss('Saved document');
        await expect(entry.tab('Published')).toBeDisabled();

        // Restore the title for the publish assertions below
        await title.fill('Being an American...');
        await title.press('Enter');
        await notifications.dismiss('Saved document');

        await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
        await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
        await expect(entry.tab('Draft')).toBeEnabled();
        await expect(entry.tab('Published')).toBeDisabled();
        await expect(entry.documentStatus('modified')).not.toBeVisible();

        // Press Ctrl + Shift + Enter to publish the document
        await page.keyboard.press('Control+Shift+Enter');
        await expect(entry.confirmationDialog).toBeVisible();
        await entry.confirmationDialog
          .getByRole('button', { name: 'Publish', exact: true })
          .click();
        await notifications.dismiss('Published document');

        /**
         * Now we go back to the list view to confirm our new entry has been correctly added to the database.
         */
        await new Navigation(page).mainLink('Content Manager').click();
        await expect(page).toHaveURL(LIST_URL);
        await expect(list.row('Being an American...')).toBeVisible();
        await list.openEntry('Being an American...');

        await expect(entry.heading('Being an American...')).toBeVisible();
      }
    );

    test('as a user I want to be able to discard my changes', async ({ page }) => {
      const entry = new EditViewPage(page);

      await openArticles(page);
      await new ListViewPage(page).openEntry('West Ham post match analysis');

      await entry.publishConfirmingDraftRelations();

      await entry.openMenu(entry.documentActionsButton);
      await expect(entry.documentAction('Discard changes')).toBeDisabled();
      await entry.closeMenu(); // close the menu since we're not actioning on it atm.

      await entry.textField('title').fill('West Ham vs Richmond AFC');
      await entry.saveAndWait();

      await entry.documentActionsButton.click();
      await expect(entry.documentAction('Discard changes')).not.toBeDisabled();

      await entry.documentAction('Discard changes').click();
      await new ConfirmDialog(page).confirm();

      await new Notifications(page).dismiss('Changes discarded');
    });

    test('as a user I want to unpublish a document', async ({ page }) => {
      const entry = new EditViewPage(page);

      await openArticles(page);
      await new ListViewPage(page).openEntry('West Ham post match analysis');

      await expect(entry.tab('Draft')).toBeVisible();
      await expect(entry.tab('Published')).toBeVisible();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).not.toBeDisabled();

      await entry.publishConfirmingDraftRelations();

      await expect(entry.tab('Draft')).toBeVisible();
      await expect(entry.tab('Published')).toBeVisible();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).not.toBeDisabled();
      await expect(entry.tab('Published')).not.toBeDisabled();

      await entry.documentActionsButton.click();
      await expect(entry.documentAction('Unpublish')).not.toBeDisabled();
      await entry.documentAction('Unpublish').click();

      await new Notifications(page).dismiss('Unpublished document');

      await expect(entry.tab('Draft')).toBeVisible();
      await expect(entry.tab('Published')).toBeVisible();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).not.toBeDisabled();
      await expect(entry.tab('Published')).toBeDisabled();
    });

    test('as a user I want to delete a document', async ({ page }) => {
      const entry = new EditViewPage(page);
      const list = new ListViewPage(page);

      await openArticles(page);
      await list.openEntry('West Ham post match analysis');

      await entry.headerActionsButton.click();
      await entry.headerAction('Delete entry (all locales)').click();
      await new ConfirmDialog(page).confirm();

      // Not closed: the notification shows while the view goes back to the list, and WebKit
      // never sees its Close button stable.
      await expect(entry.notification('Deleted document')).toBeVisible();

      /**
       * We're back on the list view and we can asser the document was correctly deleted.
       */
      await expect(page).toHaveURL(LIST_URL);
      await expect(list.row('West Ham post match analysis')).not.toBeVisible();
    });
  });
});
