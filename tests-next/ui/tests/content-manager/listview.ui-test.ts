import { URL } from 'node:url';

import { BASE_SEED, CREDENTIALS, expect, test } from '../../fixtures';
import { ConfirmDialog, Navigation } from '../../components';
import { BulkPublishModal, ListFilters, ListViewPage, LoginPage } from '../../pages';

const { firstname, lastname } = CREDENTIALS.admin;

test.describe('List View', () => {
  // The entries of the base seed, back before each test: tests publish, delete and log out.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.length).toBeGreaterThan(0);
    await page.goto('/admin');
  });

  test('Saved sorting survives logging in and opening the Content Manager base route', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const navigation = new Navigation(page);
    const loginPage = new LoginPage(page);

    await list.open('Article');

    const titleHeader = list.columnHeader('title');
    // The entries, in the order of the list
    const ascending = ['West Ham post match analysis', 'Why I prefer football over soccer'];
    const descending = [...ascending].reverse();

    await expect(list.entryRows).toContainText(ascending);

    if ((await titleHeader.getAttribute('aria-sort')) !== 'ascending') {
      await titleHeader.click();
    }
    await expect(titleHeader).toHaveAttribute('aria-sort', 'ascending');

    await titleHeader.click();
    await expect(titleHeader).toHaveAttribute('aria-sort', 'descending');
    await expect(list.entryRows).toContainText(descending);

    await navigation.openUserMenuItem(`${firstname} ${lastname}`, 'Log out');
    await expect(loginPage.subtitle).toBeVisible();
    await loginPage.logIn(CREDENTIALS.admin);
    await expect(navigation.userButton(`${firstname} ${lastname}`)).toBeVisible();

    await page.goto('/admin/content-manager');

    await expect(list.heading('Article')).toBeVisible();
    await expect(titleHeader).toHaveAttribute('aria-sort', 'descending');
    await expect(list.entryRows).toContainText(descending);
  });

  test('A user can filter entries', async ({ page, seeded }) => {
    const list = new ListViewPage(page);
    const filters = new ListFilters(page);
    // The documentId of the article "Why I prefer football over soccer"
    const { documentId } = seeded.entries.find(({ ref }) => ref === 'article-football')!;

    await list.open('Article');

    await filters.addText('documentId', documentId);
    await expect(filters.tag(`documentId is ${documentId}`)).toBeVisible();
    // There should be 2 rows, 1 for the header and 1 for the Article entry
    await expect(list.rows).toHaveCount(2);
  });

  test.describe('Status filter (Draft/Published)', () => {
    test('Status filter is available and filtering by Draft shows only draft entries', async ({
      page,
    }) => {
      const list = new ListViewPage(page);
      const filters = new ListFilters(page);

      await list.open('Article');

      // Base seed: Article has 2 entries (en), both draft initially
      await expect(list.heading('Article')).toBeVisible();

      await filters.addStatus('Draft (never published)');

      await expect(filters.tag('Status is draft')).toBeVisible();
      // 2 articles (draft) + 1 header row
      await expect(list.rows).toHaveCount(3);
      await expect(list.cell('draft')).toHaveCount(2);
    });

    test('Filtering by Published shows only published entries', async ({ page }) => {
      const list = new ListViewPage(page);
      const filters = new ListFilters(page);
      const publishDialog = new BulkPublishModal(page);

      await list.open('Article');

      // Publish all articles first (the base seed has 2 draft articles)
      await list.selectAll.check();
      await list.bulkPublish();
      await publishDialog.waitFor();
      await publishDialog.selectAll.check();
      await publishDialog.publish();

      await expect(list.cell('published')).toHaveCount(2);

      // Apply Status = Published filter
      await filters.addStatus('Published (all)');

      await expect(filters.tag('Status is published')).toBeVisible();
      await expect(list.rows).toHaveCount(3);
      await expect(list.cell('published')).toHaveCount(2);
    });

    test('Filtering by Published when all are draft shows no content', async ({ page }) => {
      const list = new ListViewPage(page);
      const filters = new ListFilters(page);

      await list.open('Article');

      // Base seed: 2 draft articles, none published
      await filters.addStatus('Published (all)');

      await expect(filters.tag('Status is published')).toBeVisible();
      await expect(list.emptyState).toBeVisible();
    });
  });

  test('A user should be able to navigate to the ListView of the content manager and see some entries', async ({
    page,
  }) => {
    const list = new ListViewPage(page);

    await new Navigation(page).mainLink('Content Manager').click();
    await expect(page).toHaveTitle('Article | Strapi');
    await expect(list.heading('Article')).toBeVisible();
    await expect(list.createEntryLink).toBeVisible();
  });

  test('Entries should be paginated', async ({ page }) => {
    const list = new ListViewPage(page);

    // Go to the authors list view, all three entries should be visible
    await list.open('Author');
    await expect(list.cell('draft')).toHaveCount(3);
    await expect(list.paginationLink('Go to next page')).not.toBeVisible();

    // Lower the page size to 2 to force pagination since there are 3 entries
    const newUrl = new URL(page.url());
    newUrl.searchParams.set('pageSize', '2');
    await page.goto(newUrl.toString());

    // Check that that the first page has the right content
    await expect(list.cell('draft')).toHaveCount(2);
    await expect(list.cell('Coach Beard')).toBeVisible();
    await expect(list.cell('Ted Lasso')).not.toBeVisible();
    await expect(list.paginationLink('Go to previous page')).toBeDisabled();
    await list.paginationLink('Go to next page').click();

    // Check that the second page has the right content
    await expect(list.cell('draft')).toHaveCount(1);
    await expect(list.cell('Ted Lasso')).toBeVisible();
    await expect(list.cell('Coach Beard')).not.toBeVisible();
    await expect(list.paginationLink('Go to next page')).toBeDisabled();
  });

  // @critical-path #20 (cm.bulk-delete-publish-unpublish): bulk publish → unpublish → delete on N entries.
  test(
    'A user should be able to perform bulk actions on entries',
    { tag: ['@extended'] },
    async ({ page }) => {
      const list = new ListViewPage(page);
      const navigation = new Navigation(page);
      const publishDialog = new BulkPublishModal(page);
      const confirmDialog = new ConfirmDialog(page);

      await test.step('bulk publish', async () => {
        await navigation.mainLink('Content Manager').click();
        // Select all entries to publish
        await expect(list.heading('Article')).toBeVisible();
        await expect(list.cell('draft')).toHaveCount(2);
        await list.selectAll.check();
        await list.bulkPublish();

        await publishDialog.waitFor();

        await expect(publishDialog.count('Already published', 0)).toBeVisible();
        await expect(publishDialog.count('Ready to publish', 2)).toBeVisible();
        await expect(publishDialog.count('Waiting for action', 0)).toBeVisible();
        await expect(publishDialog.count('Ready to publish changes', 0)).toBeVisible();

        const entry1 = publishDialog.entryCheckbox('West Ham post match analysis');
        const entry2 = publishDialog.entryCheckbox('Why I prefer football over soccer');

        await expect(entry1).toBeChecked();
        await expect(entry2).toBeChecked();

        await publishDialog.selectAll.uncheck();

        await expect(publishDialog.count('Already published', 0)).toBeVisible();
        await expect(publishDialog.count('Ready to publish', 0)).toBeVisible();
        await expect(publishDialog.count('Waiting for action', 0)).toBeVisible();
        await expect(publishDialog.count('Ready to publish changes', 0)).toBeVisible();

        // Check if the publish button is disabled
        await expect(publishDialog.publishButton).toBeDisabled();

        // Select all entries to publish
        await publishDialog.selectAll.check();
        await publishDialog.publishButton.click();

        // The confirmation dialog appears
        await expect(publishDialog.confirmation).toContainText(
          'Are you sure you want to publish these entries?'
        );
        await publishDialog.confirmPublish();

        await expect(list.cell('published')).toHaveCount(2);
      });

      await test.step('bulk unpublish', async () => {
        await navigation.mainLink('Content Manager').click();

        await expect(page).toHaveTitle('Article | Strapi');
        await expect(list.heading('Article')).toBeVisible();
        await expect(list.cell('published')).toHaveCount(2);

        // Select all entries to unpublish
        await list.selectAll.check();
        await list.bulkAction('Unpublish').click();

        // The confirmation dialog appears
        await expect(confirmDialog.root).toContainText(
          'Are you sure you want to unpublish these entries?'
        );
        await confirmDialog.confirm();

        await expect(list.cell('draft')).toHaveCount(2);
      });

      await test.step('bulk delete', async () => {
        // Select all entries to delete
        await expect(list.heading('Article')).toBeVisible();
        await list.selectAll.check();
        await list.bulkAction('Delete').click();

        // The confirmation dialog appears
        await expect(confirmDialog.root).toContainText(
          'Are you sure you want to delete these entries?'
        );
        await confirmDialog.confirm();

        await expect(list.emptyState).toBeVisible();
      });
    }
  );
});
