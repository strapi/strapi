import { BASE_SEED, expect, test } from '../../../fixtures';
import { ContentTypeBuilderPage, EditViewPage, ListViewPage } from '../../../pages';
import { addFieldsToContentType } from '../fields';

test.describe('CTB - Edit schema without data loss', { tag: ['@critical', '@smoke'] }, () => {
  // The base seed is seeded by the test that reads `seeded` (its West Ham article) only.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test', changesSchema: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('Renaming a field preserves existing content data', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await addFieldsToContentType(page, 'Article', [{ type: 'text', name: 'bio' }]);

    await list.open('Article');
    await list.createEntry();
    await entry.textField('title').fill('Rename test entry');
    await entry.textField('bio').fill('preserved bio content');
    await entry.saveAndWait();

    // Prove the original value reached the API before exercising the rename.
    await list.open('Article');
    await list.openEntry('Rename test entry');
    await expect(entry.textField('bio')).toHaveValue('preserved bio content');

    await builder.open('Article');
    await builder.editField('bio');
    await builder.fieldDialog.name.fill('biography');
    await builder.fieldDialog.finish();
    await builder.save({ renames: 'preserve' });

    await list.open('Article');
    await list.openEntry('Rename test entry');
    await expect(entry.textField('biography')).toHaveValue('preserved bio content');
  });

  test('Adding then removing a field does not corrupt existing entries', async ({
    page,
    seeded,
  }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'article-west-ham')).toBe(true);
    const builder = new ContentTypeBuilderPage(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    // Baseline: the seeded entry has its title
    await list.open('Article');
    await list.openEntry('West Ham post match analysis');
    await expect(entry.textField('title')).toHaveValue('West Ham post match analysis');
    await expect(entry.textField('slug')).toHaveValue('west-ham-post-match-analysis');

    // Add a new field — existing data must survive the schema change + restart
    await addFieldsToContentType(page, 'Article', [{ type: 'text', name: 'tempnotes' }]);
    await list.open('Article');
    await list.openEntry('West Ham post match analysis');
    await expect(entry.textField('title')).toHaveValue('West Ham post match analysis');
    await expect(entry.textField('slug')).toHaveValue('west-ham-post-match-analysis');

    // Remove the field again — existing data must still survive
    await builder.open('Article');
    await builder.deleteField('tempnotes');
    await builder.save();

    await list.open('Article');
    await list.openEntry('West Ham post match analysis');
    await expect(entry.textField('title')).toHaveValue('West Ham post match analysis');
    await expect(entry.textField('slug')).toHaveValue('west-ham-post-match-analysis');
  });
});
