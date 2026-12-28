import { BASE_SEED, expect, test } from '../../fixtures';
import { Notifications } from '../../components';
import { ListConfigurationPage, ListViewPage } from '../../pages';

test.describe('Bulk actions', () => {
  // The articles of the base seed, and the default view configuration, back before each test:
  // the test turns the bulk actions off.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ uid }) => uid === 'api::article.article')).toBe(true);
    await page.goto('/admin');
  });

  test('As a user I want to be able to disable the bulk actions on a content type', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const configuration = new ListConfigurationPage(page);

    await list.open('Article');
    await list.selectAll.click();
    await expect(list.bulkAction('Publish')).toBeVisible();
    await list.configureView();
    await configuration.waitFor('Article');
    await configuration.setting('Enable bulk actions').uncheck();
    await configuration.save();
    await expect(new Notifications(page).get('Saved')).toBeVisible();
    await configuration.back();
    await expect(list.heading('Article')).toBeVisible();
    await list.selectAllEntries();
    await expect(list.bulkAction('Publish')).not.toBeVisible();
  });
});
