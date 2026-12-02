import { CREDENTIALS, expect, test } from '../../fixtures';
import { Navigation } from '../../components';
import { HomePage, LoginPage } from '../../pages';

const { firstname, lastname } = CREDENTIALS.admin;

test.describe('Log Out', () => {
  // Logging out ends the Super Admin's saved session: back to the snapshot before each test.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await new HomePage(page).goto(firstname);
  });

  test('a user should be able to logout', async ({ page }) => {
    await new Navigation(page).openUserMenuItem(`${firstname} ${lastname}`, 'Log out');

    await expect(new LoginPage(page).subtitle).toBeVisible();
  });
});
