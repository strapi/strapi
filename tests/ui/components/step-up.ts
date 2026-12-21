import { expect, type Locator } from '@playwright/test';

/**
 * How a test confirms it is the user in a step-up: a code (an authenticator code or a recovery
 * code, in the one field), the password of an account with no second factor, or a passkey.
 */
export type StepUpProof = { code: string } | { password: string } | { passkey: true };

/**
 * The step-up inside a dialog of the panel (two-factor authentication, `unstableAdminMfa`): the
 * fields that ask the user to confirm it is them before a sensitive action. Which field shows
 * depends on the account (`reauthMethods` of `/mfa/me`), not on the test: a code field for an
 * enrolled account, its password for an account with no second factor, and a passkey prompt
 * first for an account with a passkey.
 */
export class StepUp {
  /** The field of a code: an authenticator code or a recovery code. */
  readonly code: Locator;

  /** The password field of an account with no second factor. */
  readonly password: Locator;

  /** Shown in place of the code field when the step-up uses a passkey. */
  readonly passkeyPrompt: Locator;

  private readonly useCodeButton: Locator;

  private readonly usePasskeyButton: Locator;

  /** `root`: the dialog the step-up is in. */
  constructor(root: Locator) {
    this.code = root.getByRole('textbox', { name: 'Authentication code' });
    this.password = root.getByLabel('Your password');
    this.passkeyPrompt = root.getByText('your device asks you to confirm with a passkey');
    this.useCodeButton = root.getByRole('button', { name: 'Use a code instead' });
    this.usePasskeyButton = root.getByRole('button', { name: 'Use a passkey instead' });
  }

  /** Fills in the proof, switching between the code and the passkey when the account has both. */
  async prove(proof: StepUpProof) {
    if ('password' in proof) {
      await this.password.fill(proof.password);
      return;
    }
    if ('code' in proof) {
      await expect(this.code.or(this.useCodeButton)).toBeVisible();
      if (await this.useCodeButton.isVisible()) {
        await this.useCodeButton.click();
      }
      await this.code.fill(proof.code);
      return;
    }
    await expect(this.passkeyPrompt.or(this.usePasskeyButton)).toBeVisible();
    if (await this.usePasskeyButton.isVisible()) {
      await this.usePasskeyButton.click();
    }
    await expect(this.passkeyPrompt).toBeVisible();
  }
}
