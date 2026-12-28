import { expect, test } from '../../../fixtures';
import { ConfirmDialog } from '../../../components';
import { ContentTypeBuilderPage, EditViewPage, ListViewPage } from '../../../pages';

// Critical path #4 deep — ctb.edit-schema.destructive-changes-warn (@extended)
//
// Deleting a field that conditional fields depend on is a destructive change: the CTB warns before
// allowing it. This test creates an entry holding data, deletes the depended-on field (`likesCats`,
// which `bestFriendCats` and `preferredCatPersonality` are conditional on), confirms the warning,
// and verifies the schema change applies cleanly while the entry's surviving data is preserved.
test.describe(
  'CTB - Destructive schema change warns and preserves data',
  { tag: ['@extended'] },
  () => {
    test.use({ resetScope: 'test', changesSchema: true });

    test.beforeEach(async ({ page }) => {
      await page.goto('/admin');
    });

    test('Deleting a field that conditional fields depend on warns, then preserves other data', async ({
      page,
    }) => {
      const builder = new ContentTypeBuilderPage(page);
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);
      const warning = new ConfirmDialog(page);

      // 1. Create a Dog entry holding data, including a value in the field we will delete.
      await list.open('Dog');
      await list.createEntry();
      await entry.textField('name').fill('Rex');
      await entry.checkbox('likesCats').click();
      await expect(entry.checkbox('likesCats')).toBeChecked();
      await entry.saveAndWait();

      // 2. In the CTB, delete `likesCats` — `bestFriendCats` and `preferredCatPersonality` are
      //    conditional on it, so this is a destructive change.
      await builder.open('Dog');
      await builder.deleteField('likesCats');

      // 3. The warning dialog names the dependent fields and asks for confirmation.
      await expect(warning.root).toContainText('bestFriendCats');
      await expect(warning.root).toContainText('preferredCatPersonality');
      await warning.confirm();

      // 4. Persist the schema change.
      await builder.save();

      // 5a. The field is gone from the schema (its delete control no longer exists).
      await expect(builder.deleteFieldButton('likesCats')).toHaveCount(0);

      // 5b. Clean DB state: the entry still exists with its surviving data intact.
      await list.open('Dog');
      await list.openEntry('Rex');
      await expect(entry.textField('name')).toHaveValue('Rex');
    });
  }
);
