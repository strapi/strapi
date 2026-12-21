import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The second step of a login with two-factor authentication (`unstableAdminMfa`): after the
 * password, a code, a recovery code or a passkey.
 */
export class MfaChallengePage {
  readonly heading: Locator;

  /** `Authentication code`, or `Recovery code` for an account with no authenticator app. */
  readonly code: Locator;

  /** `Trust this device for N days`, when the organisation allows trusted devices. */
  readonly trustDevice: Locator;

  /** `Use a passkey`, when the account has a passkey and the browser can use it. */
  readonly passkeyButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Two-factor authentication', level: 1 });
    this.code = page.getByRole('textbox', { name: /^(Authentication|Recovery) code/ });
    this.trustDevice = page.getByRole('checkbox', { name: /^Trust this device for/ });
    this.passkeyButton = page.getByRole('button', { name: 'Use a passkey' });
  }

  async waitFor() {
    await expect(this.heading).toBeVisible();
  }

  /** Submits a code, ticking `Trust this device` first when `trust` is set. */
  async submitCode(code: string, { trust = false }: { trust?: boolean } = {}) {
    await this.waitFor();
    await this.code.fill(code);
    if (trust) {
      await this.trustDevice.check();
    }
    await this.page.getByRole('button', { name: 'Verify' }).click();
  }

  /** A message of the form: `That code was not accepted…`. */
  message(text: string | RegExp) {
    return this.page.getByText(text);
  }
}
