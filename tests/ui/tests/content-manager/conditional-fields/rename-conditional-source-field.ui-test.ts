import { expect, test } from '../../../fixtures';
import { ContentTypeBuilderPage, EditViewPage, ListViewPage } from '../../../pages';

test.describe('Conditional Fields - condition follows a rename of its source field', () => {
  // The test renames a field in the Content-Type Builder: the next test gets the app back.
  test.use({ resetScope: 'test', changesSchema: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('renaming the enum a condition depends on keeps the dependent field conditional', async ({
    page,
  }) => {
    const builder = new ContentTypeBuilderPage(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    // Rename Dog.personality -> temperament in the CTB
    await builder.open('Dog');
    await builder.editField('personality');
    await builder.fieldDialog.name.fill('temperament');
    await builder.fieldDialog.finish();
    // A rename must not raise the "will break these conditions" warning
    await expect(builder.text('will break these conditions')).toBeHidden();
    await builder.save({ renames: 'preserve' });

    // In the CM, favoriteToy and guardingSchedule must follow the renamed enum
    await list.open('Dog');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Rucola');
    await entry.selectEnum('temperament', 'playful');
    await expect(entry.textField('favoriteToy')).toBeVisible();

    await entry.selectEnum('temperament', 'lazy');
    await expect(entry.textField('favoriteToy')).toBeHidden();

    await entry.selectEnum('temperament', 'guard');
    await expect(entry.textField('guardingSchedule')).toBeVisible();
    await expect(entry.textField('favoriteToy')).toBeHidden();
  });
});
