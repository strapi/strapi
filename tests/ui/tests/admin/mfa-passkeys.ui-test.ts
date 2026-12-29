import type { Page } from '@playwright/test';
import { totpFor } from '@strapi/tests-shared';

import { CREDENTIALS, expect, test } from '../../fixtures';
import { Navigation } from '../../components';
import { HomePage, LoginPage, MfaChallengePage, ProfileTwoFactor, SecurityPage } from '../../pages';

const { email, password, firstname, lastname } = CREDENTIALS.admin;
const PASSKEY = 'Virtual platform key';

test.use({
  // Two-factor authentication exists only in an admin built with its future flag.
  appVariant: 'admin-mfa',
  requires: { future: ['unstableAdminMfa'] },
  // No browser runs WebAuthn on an IP literal. In `develop`, the server's relying party is
  // `localhost` (`admin.absoluteUrl`), so these tests open the panel there. The role storage
  // states are for the IP literal: the tests log in from the form.
  async baseURL({ server }, use) {
    await use(server.url.replace('127.0.0.1', 'localhost'));
  },
  role: null,
});

test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'The WebAuthn virtual authenticator is reachable only through the Chrome DevTools Protocol, which Playwright offers for Chromium only.'
);

/**
 * A platform authenticator (what Touch ID or Windows Hello looks like to the page) that approves
 * every prompt. It belongs to the page, so it outlives a logout and a new login in that page.
 */
const attachVirtualAuthenticator = async (page: Page) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
};

test.describe('Passkeys', () => {
  // Each test enrols the Super Admin and registers a passkey: back to the snapshot first.
  test.use({ resetScope: 'test' });

  let login: LoginPage;
  let challenge: MfaChallengePage;
  let profile: ProfileTwoFactor;

  /** Logs out from the user menu and in again with the password: the second step shows. */
  const logInAgain = async (page: Page) => {
    await new Navigation(page).openUserMenuItem(`${firstname} ${lastname}`, 'Log out');
    await expect(login.subtitle).toBeVisible();
    await login.logIn({ email, password });
    await challenge.waitFor();
  };

  test.beforeEach(async ({ page }) => {
    login = new LoginPage(page);
    challenge = new MfaChallengePage(page);
    profile = new ProfileTwoFactor(page);
    await attachVirtualAuthenticator(page);
    await login.goto();
    await login.logIn({ email, password });
    await expect(new HomePage(page).greeting(firstname)).toBeVisible();
  });

  test('adds a passkey after a step-up, logs in with it, and removes it', async ({ page }) => {
    await profile.goto();
    const { recoveryCodes } = await profile.enrol(password);

    // A passkey is a second factor of an enrolled account: added after a step-up.
    await expect(profile.passkeysHeading).toBeVisible();
    await profile.addPasskey(PASSKEY, { code: recoveryCodes[0] });
    await expect(profile.passkey(PASSKEY)).toContainText('Not yet');

    await logInAgain(page);
    await challenge.passkeyButton.click();
    await expect(new HomePage(page).greeting(firstname)).toBeVisible();

    await profile.goto();
    await expect(profile.passkey(PASSKEY)).toBeVisible();
    await expect(profile.passkey(PASSKEY)).not.toContainText('Not yet');

    // The step-up offers the passkey first; a code still works.
    await profile.removePasskey(PASSKEY, { code: recoveryCodes[1] });
    await expect(profile.noPasskeys).toBeVisible();

    await logInAgain(page);
    await expect(challenge.passkeyButton).toBeHidden();
  });

  test('an account with only a passkey steps up and logs in with it', async ({ page }) => {
    await profile.goto();
    const { secret } = await profile.enrol(password);
    // The enrolment spent the previous step: the current one is free.
    await profile.addPasskey(PASSKEY, { code: totpFor(secret) });

    await profile.removeAuthenticatorApp({ passkey: true });
    await expect(profile.button('Set up authenticator app')).toBeVisible();
    const codes = await profile.regenerateRecoveryCodes({ passkey: true });

    await logInAgain(page);
    await expect(challenge.code).toHaveAccessibleName(/^Recovery code/);
    await challenge.passkeyButton.click();
    await expect(new HomePage(page).greeting(firstname)).toBeVisible();

    // Turning passkeys off lowers everyone's protection: a step-up, here with a recovery code.
    const security = new SecurityPage(page);
    await security.goto();
    await security.allowPasskeys.uncheck();
    await security.saveLowering(
      { code: codes[0] },
      { title: 'Disable passkeys?', confirm: 'Disable passkeys' }
    );

    // The passkey is kept, unusable: the profile asks for an authenticator app.
    await profile.goto();
    await expect(profile.passkeysOffWarning).toBeVisible();
  });
});
