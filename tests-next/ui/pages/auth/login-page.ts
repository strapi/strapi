import { expect, type Locator, type Page } from '@playwright/test';

/** The login form (`/admin/auth/login`), shown to a logged-out user. */
export class LoginPage {
  /** The document title of the login page. */
  static readonly title = 'Strapi Admin';

  /** The line under the title: `Log in to your Strapi account`. */
  readonly subtitle: Locator;

  readonly email: Locator;

  readonly password: Locator;

  readonly loginButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.subtitle = page.getByText('Log in to your Strapi account');
    this.email = page.getByRole('textbox', { name: 'Email' });
    this.password = page.getByRole('textbox', { name: 'Password' });
    this.loginButton = page.getByRole('button', { name: 'Login', exact: true });
  }

  /** `/admin`, which a logged-out user is sent from to the login form. */
  async goto() {
    await this.page.goto('/admin');
    await expect(this.page).toHaveURL(/\/admin\/auth\/login$/);
  }

  /** Fills the form and submits it, with "Remember me" checked or not. */
  async logIn({
    email,
    password,
    rememberMe = false,
  }: {
    email: string;
    password: string;
    rememberMe?: boolean;
  }) {
    await this.email.fill(email);
    await this.password.fill(password);
    if (rememberMe) {
      await this.page.getByRole('checkbox', { name: 'Remember me' }).check();
    }
    await this.loginButton.click();
  }

  /** A message of the form: a field error (`Value is required`) or a login error. */
  message(text: string) {
    return this.page.getByText(text);
  }

  /** Opens the password recovery page (ForgotPasswordPage). */
  async forgotPassword() {
    await this.page.getByRole('link', { name: 'Forgot your password?' }).click();
  }
}

/** Password recovery (`/admin/auth/forgot-password`). */
export class ForgotPasswordPage {
  readonly heading: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Password Recovery', level: 1 });
  }

  /** Back to the login form. */
  async backToLogin() {
    await this.page.getByRole('link', { name: 'Ready to sign in?' }).click();
  }
}
