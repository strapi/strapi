import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The sign-up form of the first Super Admin (`/admin/auth/register-admin`). The panel shows it
 * only while the app has no admin user.
 */
export class RegisterPage {
  readonly firstname: Locator;

  readonly lastname: Locator;

  readonly email: Locator;

  readonly password: Locator;

  readonly confirmPassword: Locator;

  /** "Keep me updated about new features…": a checked box leads to the use case page. */
  readonly news: Locator;

  readonly submitButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.firstname = page.getByRole('textbox', { name: 'First name' });
    this.lastname = page.getByRole('textbox', { name: 'Last name' });
    this.email = page.getByRole('textbox', { name: 'Email' });
    this.password = page.getByRole('textbox', { name: 'Password', exact: true });
    this.confirmPassword = page.getByRole('textbox', { name: 'Confirm Password' });
    this.news = page.getByRole('checkbox', { name: /^Keep me updated/ });
    this.submitButton = page.getByRole('button', { name: "Let's start" });
  }

  /** `/admin`, which sends to the sign-up form while the app has no admin user. */
  async goto() {
    await this.page.goto('/admin');
    await expect(this.page).toHaveURL(/\/admin\/auth\/register-admin$/);
  }

  /** Fills every field with valid values. */
  async fill({
    firstname,
    lastname,
    email,
    password,
  }: {
    firstname: string;
    lastname: string;
    email: string;
    password: string;
  }) {
    await this.firstname.fill(firstname);
    await this.lastname.fill(lastname);
    await this.email.fill(email);
    await this.password.fill(password);
    await this.confirmPassword.fill(password);
  }

  /** A field error of the form: `Value is required`, `Passwords do not match`. */
  error(text: string) {
    return this.page.getByText(text);
  }

  async submit() {
    await this.submitButton.click();
  }
}
