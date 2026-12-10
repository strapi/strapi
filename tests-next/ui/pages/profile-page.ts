import { expect, type Locator, type Page } from '@playwright/test';

import { adminResponse } from './responses';

/** Profile settings (`/admin/me`): the logged-in user's own profile. */
export class ProfilePage {
  readonly firstname: Locator;

  readonly lastname: Locator;

  readonly email: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.firstname = page.getByRole('textbox', { name: 'First name' });
    this.lastname = page.getByRole('textbox', { name: 'Last name' });
    this.email = page.getByRole('textbox', { name: 'Email' });
  }

  /** Waits for the form, once the profile is loaded. */
  async waitFor() {
    await expect(this.page).toHaveURL(/\/admin\/me$/);
    await expect(this.firstname).not.toHaveValue('');
  }

  async save() {
    const saved = adminResponse(this.page, 'PUT', /^\/admin\/users\/me$/);
    await this.page.getByRole('button', { name: 'Save', exact: true }).click();
    await saved;
  }

  /**
   * Saves a form that changes the email: the profile asks for the current password in a
   * confirmation dialog before it sends the update.
   */
  async saveEmailChange(currentPassword: string) {
    await this.page.getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = this.page.getByRole('alertdialog', { name: 'Confirm your email change' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Current password').fill(currentPassword);
    const saved = adminResponse(this.page, 'PUT', /^\/admin\/users\/me$/);
    await dialog.getByRole('button', { name: 'Change email' }).click();
    await saved;
  }
}
