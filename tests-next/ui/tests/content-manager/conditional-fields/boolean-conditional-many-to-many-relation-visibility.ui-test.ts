import { expect, test } from '../../../fixtures';
import { EditViewPage, ListViewPage } from '../../../pages';

test.describe('Conditional Fields - Boolean-controlled conditional many-to-many relation fields', () => {
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('As a user I can toggle boolean fields to show/hide many-to-many relation fields', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await list.open('Dog');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Buddy');
    await entry.textField('age').fill('4');
    await entry.checkbox('likesCats').click();
    await expect(entry.checkbox('likesCats')).toBeChecked();

    // When likesCats is true, bestFriendCats should be visible
    await expect(entry.relationField('bestFriendCats')).toBeVisible();

    // Toggle likesCats to false
    await entry.checkbox('likesCats').click();
    await expect(entry.checkbox('likesCats')).not.toBeChecked();

    // bestFriendCats should now be hidden
    await expect(entry.relationField('bestFriendCats')).toBeHidden();
  });
});
