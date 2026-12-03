// no-code-e2e: scenario=tests-next/ui/scenarios/auth/logout.md id=auth-logout hash=5ec56efa53c8
// Generated from tests-next/ui/scenarios/auth/logout.md. Do not edit by hand: change the scenario instead.
import { CREDENTIALS, expect, test } from '../../../fixtures';
import { Navigation } from '../../../components';
import { HomePage, LoginPage } from '../../../pages';

const { firstname, lastname } = CREDENTIALS.admin;

test.describe('Log out of the admin panel', () => {
  // Logging out ends the Super Admin's saved session: back to the snapshot before each test.
  test.use({ resetScope: 'test' });

  test(
    'logs out and redirects to the login page when opening the home page again',
    { tag: ['@critical'] },
    async ({ page }) => {
      await new HomePage(page).goto(firstname);
      await new Navigation(page).openUserMenuItem(`${firstname} ${lastname}`, 'Log out');

      const loginPage = new LoginPage(page);
      await expect(page).toHaveURL(/\/admin\/auth\/login$/);
      await expect(loginPage.subtitle).toBeVisible();
      await expect(loginPage.email).toBeVisible();
      await expect(loginPage.password).toBeVisible();

      // Step 4: opening the home page again redirects to the login page.
      await page.goto('/admin');
      await expect(page).toHaveURL(/\/admin\/auth\/login$/);
      await expect(loginPage.email).toBeVisible();
    }
  );
});
