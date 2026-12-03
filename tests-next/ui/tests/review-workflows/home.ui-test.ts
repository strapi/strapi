import { BASE_SEED, CREDENTIALS, expect, test } from '../../fixtures';
import { HomePage, ListViewPage, ReviewWorkflowsPanel } from '../../pages';

const admin = CREDENTIALS.admin;
const ADMIN_FULL_NAME = `${admin.firstname} ${admin.lastname}`;

test.describe('Home', () => {
  // The base seed's articles, in the Default workflow, as in `with-admin`.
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

  test('a user should see the last entries assigned to them', { tag: '@ee' }, async ({ page }) => {
    const home = new HomePage(page);
    const list = new ListViewPage(page);
    const panel = new ReviewWorkflowsPanel(page);

    const assignedWidget = home.widget('Assigned to me');
    await expect(assignedWidget).toBeVisible();

    // Make content update in the CM and assign it to the current user
    await list.open('Article');
    await list.openEntry('West Ham post match analysis');

    // Assign the entry to the current user
    await panel.assignTo(ADMIN_FULL_NAME);

    // Go back to the home page, the assigned entry should be visible in the assigned widget
    await home.open();
    const assignedEntry = home.widgetRow('Assigned to me', /^west ham/i);
    await expect(assignedEntry).toBeVisible();
    await expect(home.widgetRowCell('Assigned to me', /^west ham/i, /^west ham/i)).toBeVisible();
    await expect(home.widgetRowCell('Assigned to me', /^west ham/i, /draft/i)).toBeVisible();
  });
});
