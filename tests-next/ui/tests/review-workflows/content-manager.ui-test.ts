import { BASE_SEED, CREDENTIALS, expect, test } from '../../fixtures';
import { ListViewPage, ReviewWorkflowsPanel } from '../../pages';

const EDITOR = `${CREDENTIALS.editor.firstname} ${CREDENTIALS.editor.lastname}`;
const ARTICLE = 'West Ham post match analysis';

test.describe('content-manager', () => {
  // The base seed's articles, at the first stage of the Default workflow, as in `with-admin`.
  // Each test changes the article's assignee or stage: reset before each.
  test.use({
    seedPlan: {
      ...BASE_SEED,
      reviewWorkflows: [{ name: 'Default', contentTypes: ['api::article.article'] }],
    },
    resetScope: 'test',
    requires: { ee: ['review-workflows'] },
  });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.reviewWorkflows).toHaveLength(1);
    await page.goto('/admin');
  });

  test(
    'I want to assign a document to a user and see this update in the list-view afterwards',
    { tag: '@ee' },
    async ({ page }) => {
      const list = new ListViewPage(page);
      const panel = new ReviewWorkflowsPanel(page);

      await list.open('Article');
      await list.openEntry(ARTICLE);

      await panel.assignTo(EDITOR);
      // Fails if the document isn't updated with the assignee: the panel shows the refetched one.
      await expect(panel.assignee).toHaveValue(EDITOR);

      // Go back to ensure the list view has correctly updated
      await list.open('Article');
      await expect(list.cell(EDITOR)).toBeVisible();

      // Finally, go back to the entry to assert that it did indeed update
      await list.openEntry(ARTICLE);
      await expect(panel.assignee).toBeVisible();
      await expect(panel.assignee).toHaveValue(EDITOR);
    }
  );

  test(
    'I want to change the stage of a document and see this update in the list-view afterwards',
    { tag: '@ee' },
    async ({ page }) => {
      const list = new ListViewPage(page);
      const panel = new ReviewWorkflowsPanel(page);

      await list.open('Article');
      await list.openEntry(ARTICLE);

      await panel.moveTo('In progress');
      // Fails if the document isn't updated with the stage: the panel shows the refetched one.
      await expect(panel.stage).toHaveText('In progress');

      // Go back to ensure the list view has correctly updated
      await list.open('Article');
      await expect(list.cell('In progress')).toBeVisible();

      // Finally, go back to the entry to assert that it did indeed update
      await list.openEntry(ARTICLE);
      await expect(panel.stage).toBeVisible();
      await expect(panel.stage).toHaveText('In progress');
    }
  );

  // Critical path #22 (workflows.review-stages): a full review lifecycle — assign a reviewer and
  // move the document forward through every stage of the Default workflow, confirming each update
  // persists and the list view reflects the final stage + assignee.
  test(
    'a reviewer can be assigned and the document moved through every review stage',
    { tag: ['@release', '@ee'] },
    async ({ page }) => {
      const list = new ListViewPage(page);
      const panel = new ReviewWorkflowsPanel(page);

      await list.open('Article');
      await list.openEntry(ARTICLE);

      // Assign a reviewer.
      await panel.assignTo(EDITOR);
      await expect(panel.assignee).toHaveValue(EDITOR);

      // Move through each subsequent stage of the Default workflow in order.
      for (const stage of ['Ready to review', 'In progress', 'Reviewed']) {
        await panel.moveTo(stage);
        await expect(panel.stage).toHaveText(stage);
      }

      // The list view reflects the final stage and the assignee.
      await list.open('Article');
      await expect(list.cell('Reviewed')).toBeVisible();
      await expect(list.cell(EDITOR)).toBeVisible();
    }
  );
});
