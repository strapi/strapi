import { expect, test } from '../../../fixtures';
import { EditViewPage, ListViewPage } from '../../../pages';
import { Notifications } from '../../../components';
import { addFieldsToContentType } from '../../content-type-builder/fields';

test.describe('Edit View - Enumeration Fields Testing', () => {
  // The test adds a field to Cat in the Content-Type Builder: the app is restored after the
  // file, so the legacy step that deleted the field again is gone.
  test.use({ changesSchema: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('should test enumeration fields - required vs non-required behavior', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await addFieldsToContentType(page, 'Cat', [
      {
        type: 'enumeration',
        name: 'hair',
        enumeration: { values: ['White', 'Black'] },
        advanced: { required: true },
      },
    ]);

    // Go to the content manager and create a new entry
    await list.open('Cat');
    await list.createEntry();
    await entry.waitFor('Create an entry');

    await entry.textField('name').fill('Zoe');
    await entry.publishButton.click();
    await new Notifications(page).dismissError('There are validation errors');

    await entry.selectEnum('hair', 'White');
    await entry.selectEnum('personality', 'friendly');
    await entry.publishAndWait();

    // Reset "personality" combobox value
    await entry.selectEnum('personality', 'Choose here');

    // Reset option should not be clickable in "hair" combobox
    await entry.enumField('hair').click();
    await expect(entry.enumOption('Choose here')).toBeDisabled();
    await entry.enumOption('White').click();

    await entry.publishAndWait();
  });
});
