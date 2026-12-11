import { expect, type Locator, type Page } from '@playwright/test';

import { timeLeftInStep, totpFor } from '@strapi/tests-shared';

import { Notifications, StepUp, type StepUpProof } from '../components';

/**
 * The two-factor sections of Profile settings (`/admin/me`, `unstableAdminMfa`): the
 * authenticator app and recovery codes, passkeys and trusted devices. Every sensitive action
 * asks for a step-up in its own dialog first (`StepUp`).
 */
export class ProfileTwoFactor {
  readonly heading: Locator;

  /** `Enabled since …` once an authenticator app or a passkey is set up. */
  readonly enabledSince: Locator;

  readonly notSetUp: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Two-factor authentication' });
    this.enabledSince = page.getByText(/^Enabled since/);
    this.notSetUp = page.getByText('Not set up', { exact: true });
  }

  async goto() {
    await this.page.goto('/admin/me');
    await expect(this.heading).toBeVisible();
  }

  /** `N recovery codes left`. */
  recoveryCodesLeft(count: number) {
    return this.page.getByText(`${count} recovery codes left`);
  }

  button(name: string) {
    return this.page.getByRole('button', { name, exact: true });
  }

  /**
   * Sets up two-factor authentication from `Set up two-factor authentication`: the password
   * step-up, the scan step (read from the manual key) and the recovery codes.
   *
   * The verification spends the code of the previous step, so the test can use a code of the
   * current step at once (see `totpFor`).
   */
  async enrol(password: string) {
    await this.button('Set up two-factor authentication').click();
    const dialog = this.page.getByRole('dialog', { name: 'Set up two-factor authentication' });
    await new StepUp(dialog).prove({ password });
    await dialog.getByRole('button', { name: 'Continue' }).click();
    return this.verifyAndSaveCodes(dialog, { stepsAgo: 1 });
  }

  /**
   * `Replace authenticator`: a step-up with the current factor, then a new app. The new app has
   * spent no step yet, so its current code is accepted.
   */
  async replaceAuthenticator(proof: StepUpProof) {
    await this.button('Replace authenticator').click();
    const dialog = this.page.getByRole('dialog', { name: 'Replace authenticator' });
    await new StepUp(dialog).prove(proof);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    return this.verifyAndSaveCodes(dialog, { stepsAgo: 0 });
  }

  /** `Generate new recovery codes`, after a step-up. Returns the new codes, once saved. */
  async regenerateRecoveryCodes(proof: StepUpProof) {
    await this.button('Generate new recovery codes').click();
    const dialog = this.page.getByRole('dialog', { name: 'Generate new recovery codes' });
    await new StepUp(dialog).prove(proof);
    await dialog.getByRole('button', { name: 'Generate new recovery codes' }).click();
    return this.saveRecoveryCodes();
  }

  /** `Disable two-factor authentication`, after a step-up. */
  async disable(proof: StepUpProof) {
    await this.confirmWithStepUp(
      'Disable two-factor authentication',
      'Disable two-factor authentication',
      proof
    );
    await new Notifications(this.page).dismiss('Two-factor authentication disabled.');
  }

  /** `Remove authenticator app`, after a step-up: the account keeps its passkeys. */
  async removeAuthenticatorApp(proof: StepUpProof) {
    await this.confirmWithStepUp('Remove authenticator app', 'Remove authenticator app', proof);
    await new Notifications(this.page).dismiss('Authenticator app removed.');
  }

  /* ---------------------------------------------------------------------------------------------
   * Passkeys
   * -------------------------------------------------------------------------------------------*/

  get passkeysHeading() {
    return this.page.getByRole('heading', { name: 'Passkeys' });
  }

  /** The empty passkeys list. */
  get noPasskeys() {
    return this.page.getByText(/^No passkeys\./);
  }

  /** The warning of an account whose only factors are passkeys the organisation turned off. */
  get passkeysOffWarning() {
    return this.page.getByText('Set up an authenticator app', { exact: true });
  }

  /** The row of a passkey in the list, by name. */
  passkey(name: string) {
    return this.page.getByRole('row').filter({
      has: this.page.getByRole('gridcell', { name, exact: true }),
    });
  }

  /** `Add a passkey`: a name, a step-up, then the browser's own prompt. */
  async addPasskey(name: string, proof: StepUpProof) {
    await this.button('Add a passkey').click();
    const dialog = this.page.getByRole('dialog', { name: 'Add a passkey' });
    await dialog.getByRole('textbox', { name: 'Passkey name' }).fill(name);
    await new StepUp(dialog).prove(proof);
    await dialog.getByRole('button', { name: 'Add passkey' }).click();
    await expect(dialog).toBeHidden();
    await new Notifications(this.page).dismiss('Passkey added.');
  }

  /** `Remove <name>` in the passkeys list, after a step-up. */
  async removePasskey(name: string, proof: StepUpProof) {
    await this.button(`Remove ${name}`).click();
    const dialog = this.page.getByRole('alertdialog', { name: 'Remove this passkey?' });
    await new StepUp(dialog).prove(proof);
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(dialog).toBeHidden();
    await new Notifications(this.page).dismiss('Passkey removed.');
  }

  /* ---------------------------------------------------------------------------------------------
   * Trusted devices
   * -------------------------------------------------------------------------------------------*/

  get trustedDevicesHeading() {
    return this.page.getByRole('heading', { name: 'Trusted devices' });
  }

  /** The empty trusted devices list. */
  get noTrustedDevices() {
    return this.page.getByText(/^No trusted devices\./);
  }

  /** The row of the browser the page runs in, in the trusted devices list. */
  get thisDevice() {
    return this.page
      .getByRole('row')
      .filter({ has: this.page.getByText('This device', { exact: true }) });
  }

  /** Removes the browser the page runs in from the trusted devices. */
  async removeThisDevice() {
    await this.thisDevice.getByRole('button', { name: /^Remove / }).click();
    await this.page
      .getByRole('alertdialog', { name: 'Remove trusted device?' })
      .getByRole('button', { name: 'Remove', exact: true })
      .click();
    await new Notifications(this.page).dismiss('Trusted device removed.');
  }

  /* -------------------------------------------------------------------------------------------*/

  /** A confirmation dialog of the section (`alertdialog`) whose submit needs a step-up. */
  private async confirmWithStepUp(button: string, title: string, proof: StepUpProof) {
    await this.button(button).click();
    const dialog = this.page.getByRole('alertdialog', { name: title });
    await new StepUp(dialog).prove(proof);
    await dialog.getByRole('button', { name: button, exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  /** The scan step of an enrolment: the code of the manual key, then the recovery codes. */
  private async verifyAndSaveCodes(dialog: Locator, { stepsAgo }: { stepsAgo: number }) {
    // Shown in groups of four for reading: the bare key is what an authenticator app needs.
    const key = dialog.getByTestId('mfa-manual-key');
    await expect(key).toBeVisible();
    const secret = ((await key.textContent()) ?? '').replace(/\s+/g, '');
    if (stepsAgo > 0) {
      // Room for the form and the request: the previous step's code is refused once the step ends.
      await timeLeftInStep(8);
    }
    await dialog
      .getByRole('textbox', { name: 'Authentication code' })
      .fill(totpFor(secret, { stepsAgo }));
    await dialog.getByRole('button', { name: 'Verify' }).click();
    return { secret, recoveryCodes: await this.saveRecoveryCodes() };
  }

  /** The `Save your recovery codes` step: reads the codes and confirms they are saved. */
  private async saveRecoveryCodes() {
    const dialog = this.page.getByRole('dialog', { name: 'Save your recovery codes' });
    const codes = dialog.getByTestId('mfa-recovery-code');
    await expect(codes).toHaveCount(10);
    const recoveryCodes = (await codes.allTextContents()).map((code) => code.trim());
    await dialog.getByRole('checkbox', { name: 'I have saved these codes somewhere safe' }).check();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toBeHidden();
    return recoveryCodes;
  }
}
