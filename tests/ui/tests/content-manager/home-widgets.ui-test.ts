import { BASE_SEED, CREDENTIALS, expect, test } from '../../fixtures';
import { EditViewPage, EntriesWidgets, HomePage, ListViewPage } from '../../pages';

const WEST_HAM = 'West Ham post match analysis';

// `@smoke`: the widgets show in EE too, so these tests run there as well.
test.describe('Homepage - Content Manager Widgets', { tag: '@smoke' }, () => {
  // The legacy spec reset before each test: tests edit and publish the seeded entries.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    // Using `seeded` seeds the plan, again after each reset.
    expect(seeded.entries).not.toHaveLength(0);
    await new HomePage(page).goto(CREDENTIALS.admin.firstname);
  });

  test('a user should see the last edited entries', async ({ page }) => {
    const widgets = new EntriesWidgets(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await expect(widgets.lastEdited).toBeVisible();

    // Make content update in the CM
    await list.open('Products');
    await list.openEntry('Nike Mens 23/24 Away Stadium Jersey');
    await entry.waitFor('Nike Mens 23/24 Away Stadium Jersey');

    await entry.textField('name').fill('Nike Mens newer!');
    await entry.saveAndWait();

    // Go back to the home page, the updated entry should be the first in the table
    await new HomePage(page).open();
    const mostRecentEntry = widgets.latestRow(widgets.lastEdited);
    await expect(mostRecentEntry).toBeVisible();
    await expect(widgets.cell(mostRecentEntry, /nike mens newer!/i)).toBeVisible();
    await expect(widgets.cell(mostRecentEntry, /draft/i)).toBeVisible();
  });

  test('a user should see the last published entries', async ({ page }) => {
    const widgets = new EntriesWidgets(page);
    const home = new HomePage(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await expect(widgets.lastPublished).toBeVisible();

    // Make content update in the CM
    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);
    await entry.publishWithDraftRelations();

    // Go back to the home page, the published entry should be the first in the table with published status
    await home.open();
    const mostRecentPublishedEntry = widgets.latestRow(widgets.lastPublished);
    await expect(mostRecentPublishedEntry).toBeVisible();
    await expect(widgets.cell(mostRecentPublishedEntry, WEST_HAM)).toBeVisible();
    await expect(widgets.cell(mostRecentPublishedEntry, 'Published')).toBeVisible();

    // Now go modify the published entry
    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);
    await entry.textField('title').fill('West Ham pre match pep talk');
    await entry.saveAndWait();

    // Go back to the home page, the published entry should be the first in the table with modified status
    await home.open();
    const mostRecentModifiedEntry = widgets.latestRow(widgets.lastPublished);
    // It should still be the published data, not the modified draft data
    await expect(widgets.cell(mostRecentModifiedEntry, WEST_HAM)).toBeVisible();
    await expect(widgets.cell(mostRecentModifiedEntry, 'Modified')).toBeVisible();
  });

  test('a user should see entries per locale in the last published entries widget', async ({
    page,
  }) => {
    const widgets = new EntriesWidgets(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await expect(widgets.lastPublished).toBeVisible();

    // Create and publish an English article
    await list.open('Article');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('title').fill('West Ham Football Team');
    await entry.publishAndWait();

    // Create and publish a French entry
    await list.open('Article');
    await list.selectLocale('French (fr)');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('title').fill("L'équipe de West Ham");
    await entry.publishAndWait();

    // Go back to the home page, the recently published widget should show entries from different locales
    await new HomePage(page).open();
    await expect(widgets.row(widgets.lastPublished, 'West Ham Football Team')).toBeVisible();
    await expect(widgets.row(widgets.lastPublished, "L'équipe de West Ham")).toBeVisible();
  });

  test('a user should see the entries chart widget', async ({ page }) => {
    const widgets = new EntriesWidgets(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await expect(widgets.chart).toBeVisible();

    // By default, the chart should only show draft entries (no published/modified)
    await expect(widgets.legend('Draft')).toBeVisible();
    await expect(widgets.legend('Modified')).not.toBeVisible();
    await expect(widgets.legend('Published')).not.toBeVisible();

    await widgets.focusArc(0);
    await expect(widgets.chartTooltip).toBeVisible();

    // Get the initial draft count from the tooltip
    const initialDraftCount = Number(
      /(\d+) Draft/.exec(await widgets.chartTooltip.innerText())?.[1]
    );
    expect(initialDraftCount).toBeGreaterThan(2);

    // Publish an entry
    await list.open('Article');
    await list.openEntry(WEST_HAM);
    await entry.waitFor(WEST_HAM);
    await entry.publishWithDraftRelations();

    // Modify an entry
    await entry.back();
    await list.openEntry('Why I prefer football over soccer');
    await entry.waitFor('Why I prefer football over soccer');
    await entry.publishAndWait();
    await entry.textField('title').fill('West Ham pre match pep talk');
    await entry.saveAndWait();

    // Go back to the home page
    await new HomePage(page).open();

    // The published and modified entries should be visible in the chart
    await expect(widgets.legend('Draft')).toBeVisible();
    await expect(widgets.legend('Modified')).toBeVisible();
    await expect(widgets.legend('Published')).toBeVisible();

    await widgets.focusArc(0);
    await expect(widgets.chartTooltip).toBeVisible();
    // Should be 2 less than initial (we published 2 entries)
    await expect(widgets.chartTooltip).toContainText(`${initialDraftCount - 2} Draft`);

    await widgets.focusArc(1);
    await expect(widgets.chartTooltip).toBeVisible();
    await expect(widgets.chartTooltip).toContainText('1 Modified');

    await widgets.focusArc(2);
    await expect(widgets.chartTooltip).toBeVisible();
    await expect(widgets.chartTooltip).toContainText('1 Published');
  });
});
