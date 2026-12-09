// These tests stay here: they need the preview side editor (STRAPI_FEATURES_UNSTABLE_PREVIEW_SIDE_EDITOR), which the ui suite doesn't set yet. They move with the Content Manager preview spec.
import { test, expect } from '../../../fixtures';
import { loginWithApi } from '../../../utils/login';
import { resetDatabaseAndImportDataFromPath } from '../../../utils/dts-import';
import {
  clickAndWait,
  describeOnCondition,
  findAndClose,
  navToHeader,
} from '../../../utils/shared';

const waitForAssigneeUpdate = (page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' && response.url().includes('/assignee') && response.ok()
  );

const waitForStageUpdate = (page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' && response.url().includes('/stage') && response.ok()
  );

const goBackToArticleList = async (page) => {
  await navToHeader(page, ['Content Manager', 'Article'], 'Article');
};

const edition = process.env.STRAPI_DISABLE_EE === 'true' ? 'CE' : 'EE';

const checkAssignee = async (page) => {
  /**
   * Check the assignee combobox exists and set the assignee to our editor
   */
  await expect(page.getByRole('combobox', { name: 'Assignee' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Assignee' }).click();
  const assigneeUpdated = waitForAssigneeUpdate(page);
  await page.getByRole('option', { name: 'editor testing' }).click();
  await assigneeUpdated;

  await findAndClose(page, 'Assignee updated');

  /**
   * Double check it's updated correctly, this would fail if
   * the document is not updated with the assignee as we
   * refetch said document.
   */
  await expect(page.getByRole('combobox', { name: 'Assignee' })).toHaveValue('editor testing');
};

const checkStage = async (page) => {
  /**
   * Check the stage combobox exists and set the stage to in progress
   */
  await expect(page.getByRole('combobox', { name: 'Review stage' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Review stage' }).click();
  const stageUpdated = waitForStageUpdate(page);
  await page.getByRole('option', { name: 'In progress' }).click();
  await stageUpdated;

  await findAndClose(page, 'Review stage updated');

  /**
   * Double check it's updated correctly, this would fail if
   * the document is not updated with the stage as we
   * refetch said document.
   */
  await expect(page.getByRole('combobox', { name: 'Review stage' })).toHaveText('In progress');
};

describeOnCondition(edition === 'EE')('content-manager', () => {
  test.beforeEach(async ({ page }) => {
    await resetDatabaseAndImportDataFromPath('with-admin');
    await loginWithApi({ page });
    await page.goto('/admin');
  });

  describeOnCondition(process.env.STRAPI_FEATURES_UNSTABLE_PREVIEW_SIDE_EDITOR === 'true')(
    'Unstable Preview',
    () => {
      test('I want to change the assignee of a document from preview and see this change in the edit and list views', async ({
        page,
      }) => {
        // Open an edit view for a content type that has preview
        await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
        await clickAndWait(page, page.getByRole('link', { name: 'Article' }));
        await clickAndWait(page, page.getByRole('gridcell', { name: /west ham post match/i }));

        // Open the preview page
        await clickAndWait(page, page.getByRole('link', { name: /open preview/i }));

        await checkAssignee(page);

        // Confirm the edit view updated
        await clickAndWait(page, page.getByRole('link', { name: /close preview/i }));
        await expect(page.getByRole('combobox', { name: 'Assignee' })).toBeVisible();
        await expect(page.getByRole('combobox', { name: 'Assignee' })).toHaveValue(
          'editor testing'
        );

        // Confirm the list view updated
        await goBackToArticleList(page);
        await expect(page.getByRole('gridcell', { name: 'editor testing' })).toBeVisible();
      });

      test('I want to change the stage of a document from preview and see this change in the edit and list views', async ({
        page,
      }) => {
        // Open an edit view for a content type that has preview
        await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
        await clickAndWait(page, page.getByRole('link', { name: 'Article' }));
        await clickAndWait(page, page.getByRole('gridcell', { name: /west ham post match/i }));

        // Open the preview page
        await clickAndWait(page, page.getByRole('link', { name: /open preview/i }));

        await checkStage(page);

        // Confirm the edit view updated
        await clickAndWait(page, page.getByRole('link', { name: /close preview/i }));
        await expect(page.getByRole('combobox', { name: 'Review stage' })).toBeVisible();
        await expect(page.getByRole('combobox', { name: 'Review stage' })).toHaveText(
          'In progress'
        );

        // Confirm the list view updated
        await goBackToArticleList(page);
        await expect(page.getByRole('gridcell', { name: 'In progress' })).toBeVisible();
      });
    }
  );
});
