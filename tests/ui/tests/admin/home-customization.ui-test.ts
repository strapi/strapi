import { CREDENTIALS, expect, test } from '../../fixtures';
import { HomePage } from '../../pages';

test.describe('Homepage Widget Customization', () => {
  // A test changes the Super Admin's widget layout: back to the snapshot before each test.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await new HomePage(page).goto(CREDENTIALS.admin.firstname);
  });

  test('a user should see the empty state when no widgets are available to add', async ({
    page,
  }) => {
    const home = new HomePage(page);

    await home.openAddWidget();

    // Verify empty state is shown (every widget is on the page already)
    await expect(home.addWidgetDialog.getByText('No widgets available to add')).toBeVisible();

    // Close the modal
    await home.cancelAddWidget();
    await expect(home.addWidgetDialog).toBeHidden();
  });

  test('a user should be able to delete a widget from the homepage, and add it again through the modal', async ({
    page,
  }) => {
    const home = new HomePage(page);
    const profileWidget = home.widget('Profile');

    // Find a widget to delete (let's use the Profile widget)
    await expect(profileWidget).toBeVisible();

    await home.deleteWidget('Profile');

    // Verify widget is removed
    await expect(profileWidget).not.toBeVisible();

    // Still removed after a reload: the layout was saved. The other widgets are there.
    await home.reload();
    await expect(home.widget('Project statistics')).toBeVisible();
    await expect(profileWidget).not.toBeVisible();

    // Now add it back through the modal
    await home.openAddWidget();
    await home.addWidget('Profile');

    // Verify the modal is closed
    await expect(home.addWidgetDialog).not.toBeVisible();

    // Verify the Profile widget is visible again, and still there after a reload
    await expect(profileWidget).toBeVisible();
    await home.reload();
    await expect(profileWidget).toBeVisible();
  });
});
