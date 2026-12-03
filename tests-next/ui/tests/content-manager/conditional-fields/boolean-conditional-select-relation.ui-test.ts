import { expect, test } from '../../../fixtures';
import { Notifications } from '../../../components';
import { EditViewPage, ListViewPage } from '../../../pages';

test.describe('Conditional Fields - Boolean-controlled conditional relation fields and select relation', () => {
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('As a user I can select relations in conditional fields and save them successfully', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const notifications = new Notifications(page);

    // Create a cat first
    await list.open('Cat');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Whiskers');
    await entry.textField('age').fill('3');
    await entry.selectEnum('personality', 'friendly');

    await entry.save();
    await notifications.dismiss('Saved document');

    // Navigate to Dogs
    await list.open('Dog');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Luna');
    await entry.textField('age').fill('1');
    await entry.checkbox('likesCats').click();

    // bestFriendCats relation should be visible
    await expect(entry.relationField('bestFriendCats')).toBeVisible();

    // Add Whiskers as a friend - relation fields use combobox
    await entry.addRelation('bestFriendCats', 'Whiskers');

    await entry.save();
    await notifications.dismiss('Saved document');

    // Verify the relation was saved, from the server: a picked relation shows before the save
    await page.reload();
    await entry.waitFor('Luna');
    await expect(entry.relation('Whiskers')).toBeVisible();
  });

  test(
    'As a user toggling a boolean condition shows and hides conditional fields correctly',
    { tag: ['@critical'] },
    async ({ page }) => {
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);

      await list.open('Dog');
      await list.createEntry();
      await entry.waitFor('Create an entry');
      await entry.textField('name').fill('Rex');

      // likesCats defaults to false — conditional fields should be hidden
      await expect(entry.checkbox('likesCats')).not.toBeChecked();
      await expect(entry.relationField('bestFriendCats')).not.toBeVisible();
      await expect(entry.enumField('preferredCatPersonality')).not.toBeVisible();

      // Toggle likesCats to true — conditional fields should appear
      await entry.checkbox('likesCats').click();
      await expect(entry.relationField('bestFriendCats')).toBeVisible();
      await expect(entry.enumField('preferredCatPersonality')).toBeVisible();

      // Toggle back to false — fields should hide again (regression path for 5.33.1 desync bug)
      await entry.checkbox('likesCats').click();
      await expect(entry.relationField('bestFriendCats')).not.toBeVisible();
      await expect(entry.enumField('preferredCatPersonality')).not.toBeVisible();

      // Save cleanly — no conditional field data should leak
      await entry.save();
      await new Notifications(page).dismiss('Saved document');
    }
  );
});
