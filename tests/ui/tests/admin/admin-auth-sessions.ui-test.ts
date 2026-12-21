import { CREDENTIALS, expect, test } from '../../fixtures';
import { HomePage, LoginPage } from '../../pages';

const { email, password } = CREDENTIALS.admin;

test.describe('Legacy Admin Token Migration', () => {
  // The login form and the tokens of a logged-out browser are what these tests check.
  test.use({ role: null });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('should force logout on first interaction with legacy token', async ({ page }) => {
    // Simulate pre-upgrade state: inject legacy token into localStorage
    await page.evaluate(() => {
      const legacyToken = JSON.stringify('invalid-test-token');
      localStorage.setItem('jwtToken', legacyToken);
    });

    // Try to access admin - should be redirected to login
    await page.goto('/admin');

    // Should be redirected to login page
    await expect(page).toHaveTitle(LoginPage.title);
    await expect(new LoginPage(page).subtitle).toBeVisible();
  });

  test('should maintain login state after fresh authentication', async ({ page, context }) => {
    // Clear any legacy tokens first
    await page.evaluate(() => {
      const legacyToken = JSON.stringify('legacy-token');
      localStorage.setItem('jwtToken', legacyToken);
    });

    // Navigate to login page
    await page.goto('/admin');
    await expect(page).toHaveTitle(LoginPage.title);

    // Perform fresh login
    await new LoginPage(page).logIn({ email, password });

    // Should be logged in successfully
    await expect(page).toHaveTitle(HomePage.title);

    // Verify session cookie is created
    const cookies = await context.cookies();
    const refreshCookie = cookies.find((cookie) => cookie.name === 'strapi_admin_refresh');
    expect(refreshCookie).toBeDefined();
    expect(refreshCookie?.httpOnly).toBe(true);

    // Reload page - should stay logged in (session persistence)
    await page.reload();
    await expect(page).toHaveTitle(HomePage.title);
  });

  test('should handle session expiry gracefully', async ({ page, context }) => {
    // Login first
    await new LoginPage(page).logIn({ email, password });
    await expect(page).toHaveTitle(HomePage.title);

    // Leave the running app before expiring storage so its background requests
    // cannot trigger a competing logout during the navigation under test.
    await page.goto('/admin/init');

    // Clear cookies and localStorage to simulate session expiry
    await context.clearCookies();
    await page.evaluate(() => {
      localStorage.clear();
    });

    // Navigate to trigger authentication check - should redirect to login
    await page.goto('/admin/settings');
    await expect(page).toHaveTitle(LoginPage.title);
    await expect(new LoginPage(page).subtitle).toBeVisible();
  });
});
