import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components';

/** Settings > Administration panel > Users: the list of admin users. */
export class UsersPage {
  readonly heading: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Users', level: 1 });
  }

  async goto() {
    await this.page.goto('/admin/settings/users');
    await expect(this.heading).toBeVisible();
  }

  /** Through the main navigation and the Settings menu. */
  async open() {
    await new Navigation(this.page).openSettings('Administration panel', 'Users');
    await expect(this.heading).toBeVisible();
  }

  /**
   * The rows whose text contains `text`, for example a user's full name, or
   * `` `${fullName} ${email} ${role}` `` to check a user's role.
   */
  row(text: string) {
    return this.page.getByRole('row', { name: text });
  }

  /** The "Invite new user" dialog. */
  get inviteDialog() {
    return this.page.getByRole('dialog', { name: 'Invite new user' });
  }

  /** Opens the "Invite new user" dialog. */
  async openInviteDialog() {
    await this.page.getByRole('button', { name: 'Invite new user' }).click();
    await expect(this.inviteDialog).toBeVisible();
  }

  /** A field of the "Invite new user" dialog, by label: `First name`. */
  inviteField(label: string) {
    return this.inviteDialog.getByRole('textbox', { name: label });
  }

  /**
   * Invites a user: the dialog's first name, email and one role, `Invite user`, then `Finish` on
   * the step that shows the invitation link.
   */
  async invite({ firstname, email, role }: { firstname: string; email: string; role: string }) {
    await this.openInviteDialog();
    await this.inviteField('First name').fill(firstname);
    await this.inviteField('Email').fill(email);
    await this.inviteDialog.getByRole('combobox', { name: "User's roles" }).click();
    await this.page.getByRole('option', { name: role, exact: true }).click();
    // The roles list stays open on a multi select.
    await this.page.keyboard.press('Escape');
    await this.inviteDialog.getByRole('button', { name: 'Invite user' }).click();
    await this.inviteDialog.getByRole('button', { name: 'Finish' }).click();
    await expect(this.inviteDialog).toBeHidden();
  }

  /** Closes the "Invite new user" dialog with its close (X) button. */
  async closeInviteDialog() {
    await this.inviteDialog.getByRole('button', { name: 'Close modal' }).click();
  }

  /** Closes the "Invite new user" dialog with its Cancel button. */
  async cancelInvite() {
    await this.inviteDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  }

  /** Opens a user's edit page (UserPage), by full name. */
  async openUser(fullName: string) {
    await this.row(fullName)
      .getByRole('link', { name: `Edit ${fullName}` })
      .click();
  }
}
