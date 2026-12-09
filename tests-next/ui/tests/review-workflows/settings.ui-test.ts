import { BASE_SEED, expect, test } from '../../fixtures';
import {
  EditViewPage,
  ListViewPage,
  RelationField,
  ReviewWorkflowsPanel,
  WorkflowPage,
  WorkflowsPage,
} from '../../pages';
import { Notifications } from '../../components';

test.describe('settings', () => {
  // The base seed's authors. Each test creates or changes a workflow: reset before each, so no
  // workflow or stage reaches the next test.
  test.use({
    seedPlan: BASE_SEED,
    resetScope: 'test',
    requires: { ee: ['review-workflows'] },
  });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ uid }) => uid === 'api::author.author')).toBe(true);
    await page.goto('/admin');
  });

  test(
    'as a user I want to be able to create a new workflow with three stages',
    { tag: '@ee' },
    async ({ page }) => {
      const workflows = new WorkflowsPage(page);
      const workflow = new WorkflowPage(page);
      const list = new ListViewPage(page);
      const panel = new ReviewWorkflowsPanel(page);

      // Get to the settings page
      await workflows.open();
      await workflows.createWorkflow();

      // Create the dummy workflow
      await workflow.name.fill('Articles');
      await workflow.associateTo('Author');
      for (const stage of [
        { name: 'Draft', color: 'Blue' },
        { name: 'Review', color: 'Lilac' },
        { name: 'Published', color: 'Green' },
      ]) {
        await workflow.addStage(stage.name, stage.color);
      }

      await workflow.save();
      await new Notifications(page).dismiss('Created workflow');

      // Now navigate and validate we have the updated details
      await list.open('Author');
      await list.openEntry('Ted Lasso');

      // Assert the workflows panel is visible and we're using the correct workflow
      await expect(panel.heading).toBeVisible();
      await expect(panel.assignee).toBeVisible();
      await expect(panel.stage).toBeVisible();

      await panel.stage.click();
      for (const stage of ['Review', 'Published']) {
        await expect(panel.option(stage)).toBeVisible();
      }
    }
  );

  test(
    'as a user I want to be able to edit an existing workflow',
    { tag: '@ee' },
    async ({ page }) => {
      const workflows = new WorkflowsPage(page);
      const workflow = new WorkflowPage(page);

      await workflows.open();

      // Click on the existing workflow
      await workflows.openWorkflow('Default');

      // Edit workflow name
      await workflow.name.fill('Updated Workflow');

      // Add a new stage
      await workflow.addStage('New Stage', 'Yellow');

      // Save changes
      await workflow.save();
      await new Notifications(page).dismiss('Updated workflow');

      // Verify changes
      await expect(workflow.heading('Updated Workflow')).toBeVisible();
      await expect(workflow.stage('New Stage')).toBeVisible();
    }
  );

  test(
    'as a user I want to be able to set a required stage for publishing',
    { tag: '@ee' },
    async ({ page }) => {
      const workflows = new WorkflowsPage(page);
      const workflow = new WorkflowPage(page);
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);
      const panel = new ReviewWorkflowsPanel(page);
      const notifications = new Notifications(page);

      await workflows.open();
      await workflows.createWorkflow();

      // Create the dummy workflow
      await workflow.name.fill('Publish Workflow');
      await workflow.associateTo('Author');
      for (const stage of [
        { name: 'Draft', color: 'Blue' },
        { name: 'Review', color: 'Lilac' },
        { name: 'Done', color: 'Green' },
      ]) {
        await workflow.addStage(stage.name, stage.color);
      }

      // Set a stage as required for publishing
      await workflow.setRequiredStage('Done');

      // Save workflow
      await workflow.save();
      await notifications.dismiss('Created workflow');

      // Verify changes
      await expect(workflow.requiredStage).toBeVisible();
      await expect(workflow.requiredStage).toHaveText('Done');

      // Go to the entry
      await list.open('Author');
      await list.openEntry('Ted Lasso');
      await entry.textField('name').fill('Ted Laso');
      await entry.saveAndWait();

      // Ted Lasso is linked to a draft article in the base seed — remove it so publish hits
      // review-workflow validation instead of the draft-relations confirmation dialog.
      const articles = new RelationField(page, 'articles');
      await articles.remove('Pourquoi je préfère le football au soccer');
      await expect(articles.relationItems).toHaveCount(0);
      await entry.saveAndWait();

      // Try to publish without reaching the required stage
      await entry.publishButton.click();
      await expect(
        notifications.error('Entry is not at the required stage to publish')
      ).toBeVisible();

      // Change the stage to the required one & publish
      await panel.moveTo('Done');

      await entry.publishButton.click();
      await expect(notifications.get('Published document')).toBeVisible();
    }
  );
});
