import { expect, type Locator, type Page } from '@playwright/test';

import { Notifications, StepUp, type StepUpProof } from '../../components';
import { adminResponse } from '../responses';

/** Settings > Users > a user: the edit form. */
export class UserPage {
  readonly roles: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.roles = page.getByRole('combobox', { name: "User's roles" });
  }

  /** Replaces roles in the "User's roles" select, by name. */
  async changeRoles({ remove = [], add = [] }: { remove?: string[]; add?: string[] }) {
    await this.roles.click();
    const listbox = this.page.getByRole('listbox');
    for (const role of remove) {
      await listbox.getByRole('option', { name: role, exact: true }).uncheck();
    }
    for (const role of add) {
      await listbox.getByRole('option', { name: role, exact: true }).check();
    }
    await this.page.keyboard.press('Escape');
    await expect(listbox).toBeHidden();
  }

  async save() {
    const saved = adminResponse(this.page, 'PUT', /^\/admin\/users\/\d+$/);
    await this.page.getByRole('button', { name: 'Save' }).click();
    await saved;
  }

  /** Opens a user's edit page by id, and waits for its form. */
  async goto(id: string | number) {
    await this.page.goto(`/admin/settings/users/${id}`);
    await expect(this.page.getByRole('heading', { name: /^Edit / })).toBeVisible();
  }

  /**
   * A line of the user's two-factor state (`unstableAdminMfa`): `Locked for password login
   * since …`, `Required from next login`, `Not set up`, `1 trusted device`.
   */
  mfaStatus(text: string | RegExp) {
    return this.page.getByText(text);
  }

  /** `Remove trusted devices`: every browser the user trusted asks for a code again. */
  async removeTrustedDevices() {
    await this.page.getByRole('button', { name: 'Remove trusted devices', exact: true }).click();
    await this.page
      .getByRole('alertdialog', { name: "Remove this user's trusted devices?" })
      .getByRole('button', { name: 'Remove', exact: true })
      .click();
    await new Notifications(this.page).dismiss('Trusted devices removed.');
  }

  /**
   * An action on the user's two-factor state that lowers their protection (`Unlock`, `Reset`): a
   * dialog asks the administrator for a step-up first. `title` is the dialog's, `notification`
   * the one the panel shows once done.
   */
  async lowerMfaProtection(
    button: string,
    proof: StepUpProof,
    { title, notification }: { title: string; notification: string }
  ) {
    await this.page.getByRole('button', { name: button, exact: true }).click();
    const dialog = this.page.getByRole('alertdialog', { name: title });
    await new StepUp(dialog).prove(proof);
    await dialog.getByRole('button', { name: button, exact: true }).click();
    await expect(dialog).toBeHidden();
    await new Notifications(this.page).dismiss(notification);
  }
}
