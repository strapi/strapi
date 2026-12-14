import { CREDENTIALS, expect, setRateLimits, test } from '../../fixtures';
import { ForgotPasswordPage, HomePage, LoginPage } from '../../pages';

const { email, password } = CREDENTIALS.admin;

test.describe('Login', () => {
  // The login form itself is what these tests check: they start logged out.
  test.use({ role: null });

  test.beforeEach(async ({ page }) => {
    await new LoginPage(page).goto();
  });

  test.describe('Successful login', { tag: ['@critical', '@smoke'] }, () => {
    test('A user should be able to log in with or without making their authentication persistent', async ({
      page,
      context,
    }) => {
      const login = new LoginPage(page);

      // Test without making user authentication persistent
      await login.logIn({ email, password, rememberMe: false });
      await expect(page).toHaveTitle(HomePage.title);

      // Verify session cookie is created
      const cookies = await context.cookies();
      const refreshCookie = cookies.find((cookie) => cookie.name === 'strapi_admin_refresh');
      expect(refreshCookie).toBeDefined();
      expect(refreshCookie?.httpOnly).toBe(true);

      // Each check opens a fresh tab: navigating the same tab again can hang WebKit's renderer.
      const openAdmin = async () => {
        const tab = await context.newPage();
        await tab.goto('/admin');
        return tab;
      };

      // Close page but keep context (simulates tab close, not browser restart)
      await page.close();
      const reopened = await openAdmin();
      // TODO: should still be logged in as browser context persists ?
      await expect(reopened).toHaveTitle(HomePage.title);

      // Clear cookies to simulate session expiry
      await context.clearCookies();
      await reopened.close();
      const newPage = await openAdmin();
      await expect(newPage).toHaveTitle(LoginPage.title);

      // Test with making user authentication persistent
      await new LoginPage(newPage).logIn({ email, password, rememberMe: true });
      await expect(newPage).toHaveTitle(HomePage.title);

      // Verify persistent cookie has explicit expiry
      const persistentCookies = await context.cookies();
      const persistentRefreshCookie = persistentCookies.find(
        (cookie) => cookie.name === 'strapi_admin_refresh'
      );
      expect(persistentRefreshCookie?.expires).toBeGreaterThan(-1);

      // Clear both the refresh cookie and persisted access token to simulate session expiry.
      await context.clearCookies();
      await newPage.evaluate(() => localStorage.removeItem('jwtToken'));
      await newPage.close();
      await expect(await openAdmin()).toHaveTitle(LoginPage.title);
    });
  });

  test.describe('Rate limit', () => {
    // The limits live in the server, not in the database: a reset doesn't turn them off.
    test.afterEach(async ({ server }) => {
      await setRateLimits(server, false);
    });

    test('Should display a rate limit error message after 5 attempts to login', async ({
      page,
      server,
      unique,
    }) => {
      const login = new LoginPage(page);

      await setRateLimits(server, true);

      // The limit counts attempts per email and IP: an email of its own keeps the other logins
      // of the run (and of `--repeat-each`) under it.
      await login.email.fill(`${unique('rate-limit')}@tests.strapi.io`);
      await login.password.fill(password);
      for (let i = 0; i < 6; i += 1) {
        await login.loginButton.click();
      }

      await expect(login.message('Too many requests, please try again later.')).toBeVisible();
    });
  });

  test.describe('Validations', () => {
    test('A user should see a validation errors when not passing in an email, a wrong email, not passing a password or a wrong password', async ({
      page,
    }) => {
      const login = new LoginPage(page);

      // Test without email value
      await login.password.fill(password);
      await login.loginButton.click();
      await expect(login.message('Value is required')).toBeVisible();
      await expect(login.email).toBeFocused();

      // Test without password value
      await login.email.fill(email);
      await login.password.fill('');
      await login.loginButton.click();
      await expect(login.message('Value is required')).toBeVisible();
      await expect(login.password).toBeFocused();

      // Test with a wrong email value
      await login.email.fill('e2e+wrong-email@strapi.io');
      await login.password.fill(password);
      await login.loginButton.click();
      await expect(login.message('Invalid credentials')).toBeVisible();

      // Test with a wrong password value
      await login.email.fill(email);
      await login.password.fill('wrongPassword');
      await login.loginButton.click();
      await expect(login.message('Invalid credentials')).toBeVisible();
    });
  });

  test.describe('Forgot password', () => {
    test('A user should be able to access the forgot password page', async ({ page }) => {
      const forgotPassword = new ForgotPasswordPage(page);

      // Test forgot password redirection
      await new LoginPage(page).forgotPassword();
      await expect(forgotPassword.heading).toBeVisible();

      await forgotPassword.backToLogin();
    });
  });
});
