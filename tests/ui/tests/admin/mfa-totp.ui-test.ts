import { totpFor } from '@strapi/tests-shared';

import { CREDENTIALS, LOGGED_OUT, accessToken, enrolTotp, expect, test } from '../../fixtures';
import { Navigation } from '../../components';
import { HomePage, LoginPage, MfaChallengePage, ProfilePage, ProfileTwoFactor } from '../../pages';

const { email, password, firstname, lastname } = CREDENTIALS.admin;

// Two-factor authentication exists only in an admin built with its future flag.
test.use({ appVariant: 'admin-mfa', requires: { future: ['unstableAdminMfa'] } });

test.describe('Two-factor authentication with an authenticator app', () => {
  // Each test enrols the Super Admin: back to the snapshot, not enrolled, before each one.
  test.use({ resetScope: 'test' });

  test('sets it up from the profile, then logs in with a code and with a recovery code', async ({
    page,
    browser,
  }) => {
    const profile = new ProfileTwoFactor(page);
    await profile.goto();
    await expect(profile.notSetUp).toBeVisible();

    const { secret, recoveryCodes } = await profile.enrol(password);
    expect(recoveryCodes).toHaveLength(10);
    await expect(profile.enabledSince).toBeVisible();
    await expect(profile.recoveryCodesLeft(10)).toBeVisible();

    // Another browser: the password, then the second step.
    const context = await browser.newContext({ storageState: LOGGED_OUT });
    const other = await context.newPage();
    const login = new LoginPage(other);
    const challenge = new MfaChallengePage(other);
    await login.goto();
    await login.logIn({ email, password });
    await challenge.submitCode('000000');
    await expect(challenge.message(/That code was not accepted/)).toBeVisible();
    // The enrolment spent the previous step: the current one is free.
    await challenge.submitCode(totpFor(secret));
    await expect(new HomePage(other).greeting(firstname)).toBeVisible();

    await new Navigation(other).openUserMenuItem(`${firstname} ${lastname}`, 'Log out');
    await expect(login.subtitle).toBeVisible();
    await login.logIn({ email, password });
    await challenge.submitCode(recoveryCodes[0]);
    await expect(new HomePage(other).greeting(firstname)).toBeVisible();

    const otherProfile = new ProfileTwoFactor(other);
    await otherProfile.goto();
    await expect(otherProfile.recoveryCodesLeft(9)).toBeVisible();
    await context.close();
  });

  test('regenerates the recovery codes, replaces the app and disables it, each after a step-up', async ({
    page,
    browser,
    server,
    storageStates,
  }) => {
    const { secret, recoveryCodes } = await enrolTotp(server, {
      token: accessToken(storageStates.admin),
      password,
    });
    const profile = new ProfileTwoFactor(page);
    await profile.goto();
    await expect(profile.enabledSince).toBeVisible();

    const regenerated = await profile.regenerateRecoveryCodes({ code: recoveryCodes[0] });
    expect(regenerated).toHaveLength(10);
    expect(regenerated).not.toContain(recoveryCodes[1]);
    await expect(profile.recoveryCodesLeft(10)).toBeVisible();

    // A code is spent once per account, whatever the app: the new app's verification takes the
    // current step, so the step-up before it uses a recovery code.
    const replaced = await profile.replaceAuthenticator({ code: regenerated[0] });
    expect(replaced.secret).not.toBe(secret);
    await expect(profile.recoveryCodesLeft(10)).toBeVisible();

    await profile.disable({ code: replaced.recoveryCodes[0] });
    await expect(profile.notSetUp).toBeVisible();

    // The password alone logs in again.
    const context = await browser.newContext({ storageState: LOGGED_OUT });
    const other = await context.newPage();
    const login = new LoginPage(other);
    await login.goto();
    await login.logIn({ email, password });
    await expect(new HomePage(other).greeting(firstname)).toBeVisible();
    await context.close();
  });

  test('changes the email with the current password and a step-up', async ({
    page,
    server,
    storageStates,
  }) => {
    const { secret } = await enrolTotp(server, {
      token: accessToken(storageStates.admin),
      password,
    });
    const profile = new ProfilePage(page);
    await page.goto('/admin/me');
    await profile.waitFor();

    await profile.email.fill('admin-mfa@tests.strapi.io');
    await profile.saveEmailChange(password, { code: totpFor(secret) });

    await page.reload();
    await profile.waitFor();
    await expect(profile.email).toHaveValue('admin-mfa@tests.strapi.io');
  });
});
