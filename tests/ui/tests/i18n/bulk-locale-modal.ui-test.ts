import { BASE_SEED, expect, test } from '../../fixtures';
import { BulkLocaleDialog, EditViewPage, ListViewPage } from '../../pages';

const ARTICLE = 'Why I prefer football over soccer';

test.describe('Bulk locale actions', () => {
  test.use({ seedPlan: BASE_SEED });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'article-football')).toBe(true);
    await page.goto('/admin');
  });

  test('Bulk locale modal lists all locales after creating a new localization', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const dialog = new BulkLocaleDialog(page, 'Unpublish');

    await list.open('Article');

    await expect(list.row(ARTICLE)).toBeVisible();
    await list.openEntry(ARTICLE);

    await entry.publishAndWait();

    await entry.switchLocale('Spanish (es)');

    await entry.openDocumentAction('Unpublish multiple locales');

    await expect(dialog.row(/English \(en\)/)).toBeVisible();

    await dialog.select('en').click();
    await dialog.submitButton.click();

    await expect(entry.notification('Successfully unpublished')).toBeVisible();
  });
});
