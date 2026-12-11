import { expect, type Locator, type Page } from '@playwright/test';

import { Notifications, StepUp, type StepUpProof } from '../../components';

/**
 * Settings > Administration panel > Security (`unstableAdminMfa`): two-factor enforcement, trusted
 * devices and passkeys. Each card is a region named by its heading; one Save, in the header,
 * saves them all.
 */
export class SecurityPage {
  readonly heading: Locator;

  /** The `Two-factor authentication` card. */
  readonly twoFactor: Locator;

  /** The `Requirement` select of the two-factor card. */
  readonly requirement: Locator;

  /** Shown when the administrator requires two-factor for others before enrolling. */
  readonly enrolFirstHint: Locator;

  /** The `Go to your profile` link of `enrolFirstHint`. */
  readonly profileLink: Locator;

  readonly trustPeriod: Locator;

  /** `Allow users to log in with a passkey`, in the Passkeys card. */
  readonly allowPasskeys: Locator;

  readonly saveButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Security', level: 1 });
    this.twoFactor = page.getByRole('region', { name: 'Two-factor authentication' });
    this.requirement = this.twoFactor.getByRole('combobox', { name: 'Requirement' });
    this.enrolFirstHint = this.twoFactor.getByText(
      /Set up two-factor authentication on your own account/
    );
    this.profileLink = this.twoFactor.getByRole('link', { name: 'Go to your profile' });
    this.allowPasskeys = page
      .getByRole('region', { name: 'Passkeys' })
      .getByRole('checkbox', { name: 'Allow users to log in with a passkey' });
    this.trustPeriod = page
      .getByRole('region', { name: 'Trusted devices' })
      .getByRole('spinbutton', { name: 'Trust period (days)' });
    this.saveButton = page.getByRole('button', { name: 'Save', exact: true });
  }

  async goto() {
    await this.page.goto('/admin/settings/security');
    await expect(this.heading).toBeVisible();
  }

  /** Picks a requirement: `Not required`, `Required for selected roles`, `Required for everyone`. */
  async chooseRequirement(label: string) {
    await this.requirement.click();
    await this.page.getByRole('option', { name: label }).click();
  }

  /** Picks the roles of `Required for selected roles`, by role name (`Editor`). */
  async chooseRequiredRoles(names: string[]) {
    await this.twoFactor.getByRole('combobox', { name: 'Require for these roles' }).click();
    for (const name of names) {
      await this.page.getByRole('option', { name: new RegExp(`^${name} \\(`) }).click();
    }
    await this.page.keyboard.press('Escape');
  }

  /** `Save` with nothing to confirm: a change that raises nothing nor lowers anything. */
  async save() {
    await this.saveButton.click();
    await this.saved();
  }

  /** `Save`, then `Require` in the dialog that confirms a higher two-factor requirement. */
  async saveRaisingRequirement() {
    await this.saveButton.click();
    await this.page
      .getByRole('alertdialog', { name: 'Require two-factor authentication?' })
      .getByRole('button', { name: 'Require' })
      .click();
    await this.saved();
  }

  /**
   * `Save` of a change that lowers protection: a dialog asks for a step-up first. `title` and
   * `confirm` are those of the dialog (`Lower two-factor requirements?`, `Lower requirements`).
   */
  async saveLowering(proof: StepUpProof, { title, confirm }: { title: string; confirm: string }) {
    await this.saveButton.click();
    const dialog = this.page.getByRole('alertdialog', { name: title });
    await new StepUp(dialog).prove(proof);
    await dialog.getByRole('button', { name: confirm, exact: true }).click();
    await expect(dialog).toBeHidden();
    await this.saved();
  }

  private async saved() {
    await new Notifications(this.page).dismiss('Security settings saved.');
  }
}
