import { expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';
import { addFieldsToContentType } from '../content-type-builder/fields';

test.describe('Decimal field hint with min/max values', () => {
  // The test adds a field to Country in the Content-Type Builder: the app is restored after the
  // file, so the legacy step that deleted the field again is gone.
  test.use({ changesSchema: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('should display correct hint for decimal field with min/max values in content manager', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const contentTypeName = 'Country';

    await addFieldsToContentType(page, contentTypeName, [
      {
        type: 'number',
        name: 'GDP',
        number: { format: 'decimal' },
        advanced: {
          minimum: 0,
          maximum: 100,
        },
      },
    ]);

    await list.open(contentTypeName);
    await list.createEntry();
    await entry.waitFor('Create an entry');

    await expect(entry.text('min. 0 / max. 100')).toBeVisible();
    await expect(entry.text('min. 3 characters')).toBeVisible();
  });
});
