import { CREDENTIALS, expect, test } from '../../fixtures';
import { LoginPage } from '../../pages';

// Tests of the login form itself. Every other test starts logged in through its role's storage
// state; a test that logs out and in again (content-manager/listview) also uses LoginPage.
test.use({ role: null });

const { email, password, firstname } = CREDENTIALS.admin;

test.beforeEach(async ({ page }) => {
  const loginPage = new LoginPage(page);
  await loginPage.goto();
  await expect(loginPage.subtitle).toBeVisible();
});

test('logs in with the login form', { tag: '@smoke' }, async ({ page }) => {
  await new LoginPage(page).logIn({ email, password });

  await expect(page.getByRole('heading', { name: `Hello ${firstname}` })).toBeVisible();
});

test('rejects a wrong password', async ({ page }) => {
  const loginPage = new LoginPage(page);

  await loginPage.logIn({ email, password: `${password}-wrong` });

  await expect(loginPage.message('Invalid credentials')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/auth\/login$/);
});
