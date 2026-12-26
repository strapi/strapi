import { queryDb } from '@strapi/tests-shared';

import { expect, test } from '../../fixtures';
import { HomePage, RegisterPage } from '../../pages';

const ADMIN = {
  firstname: 'John',
  lastname: 'Smith',
  email: 'test@testing.com',
  password: 'Testing123!',
};

test.describe('Sign Up', () => {
  // A fresh instance has no admin user: the panel then opens on the sign-up form. The role users
  // of the snapshot are deleted before each test, and the reset after it brings them back.
  test.use({ role: null, resetScope: 'test' });

  test.beforeEach(async ({ page, server }) => {
    await queryDb(server, 'admin::user', 'deleteMany', { where: {} });

    const register = new RegisterPage(page);
    await register.goto();
    await register.fill(ADMIN);
  });

  test('a user cannot submit the form if the first name field is not filled', async ({ page }) => {
    const register = new RegisterPage(page);

    await register.firstname.fill('');
    await register.submit();
    await expect(register.firstname).toBeFocused();
    await expect(register.error('Value is required')).toBeVisible();
  });

  test('a user cannot submit the form if the email is: not provided, not lowercase or not a valid email address', async ({
    page,
  }) => {
    const register = new RegisterPage(page);

    const fillEmailAndSubmit = async (emailValue: string) => {
      await register.email.fill(emailValue);
      await register.submit();
      await expect(register.email).toBeFocused();
    };

    await fillEmailAndSubmit('');
    await expect(register.error('Value is required')).toBeVisible();

    await fillEmailAndSubmit(ADMIN.email.toUpperCase());
    await expect(register.error('The value must be a lowercase string')).toBeVisible();

    await fillEmailAndSubmit('notanemail');
    await expect(register.error('This is not a valid email')).toBeVisible();
  });

  test("a user cannot submit the form if a password isn't provided or doesn't meet the password validation requirements", async ({
    page,
  }) => {
    const register = new RegisterPage(page);

    const fillPasswordAndSubmit = async (passwordValue: string) => {
      await register.password.fill(passwordValue);
      await register.submit();
      await expect(register.password).toBeFocused();
    };

    await fillPasswordAndSubmit('');
    await expect(register.error('Value is required')).toBeVisible();

    await fillPasswordAndSubmit('noNumberInHere');
    await expect(register.error('Password must contain at least one number')).toBeVisible();

    await fillPasswordAndSubmit('lowerca5e');
    await expect(
      register.error('Password must contain at least one uppercase character')
    ).toBeVisible();

    await fillPasswordAndSubmit('S4ort');
    await expect(register.error('The value is too short')).toBeVisible();

    await fillPasswordAndSubmit('doesNotMatch');
    await expect(register.error('Passwords do not match')).toBeVisible();
  });

  test(
    'a user should be able to signup when the strapi instance starts fresh',
    { tag: ['@critical', '@smoke'] },
    async ({ page }) => {
      await new RegisterPage(page).submit();

      await expect(page).toHaveTitle(HomePage.title);
    }
  );

  test('a user should be redirected to /usecase page if they mark news as true', async ({
    page,
  }) => {
    const register = new RegisterPage(page);

    await register.news.check();
    await register.submit();

    // Assert that we're on the /usecase page
    await expect(page).toHaveURL(/\/usecase/);

    await expect(register.error('Tell us a bit more about yourself')).toBeVisible();
  });
});
