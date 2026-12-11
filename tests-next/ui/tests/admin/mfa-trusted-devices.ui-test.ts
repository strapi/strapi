import type { BrowserContext } from '@playwright/test';
import { totpFor } from '@strapi/tests-shared';

import {
  CREDENTIALS,
  LOGGED_OUT,
  TRUST_COOKIE,
  accessToken,
  adminUserId,
  enrolTotp,
  expect,
  test,
} from '../../fixtures';
import { Navigation } from '../../components';
import {
  HomePage,
  LoginPage,
  MfaChallengePage,
  ProfileTwoFactor,
  SecurityPage,
  UserPage,
} from '../../pages';

const admin = CREDENTIALS.admin;
const editor = CREDENTIALS.editor;

// Two-factor authentication exists only in an admin built with its future flag.
test.use({ appVariant: 'admin-mfa', requires: { future: ['unstableAdminMfa'] } });

const trustCookie = async (context: BrowserContext) =>
  (await context.cookies()).find((cookie) => cookie.name === TRUST_COOKIE);

test.describe('Trusted devices', () => {
  // Each test enrols users and trusts browsers: back to the snapshot first.
  test.use({ resetScope: 'test' });

  test('trusts the browser after a code, skips the code next time, and is removed from the profile', async ({
    page,
    browser,
    server,
    storageStates,
  }) => {
    // Shortening the trust period lowers nothing: no step-up.
    const security = new SecurityPage(page);
    await security.goto();
    await expect(security.trustPeriod).toHaveValue('30');
    await security.trustPeriod.fill('7');
    await security.save();

    const { secret } = await enrolTotp(server, {
      token: accessToken(storageStates.admin),
      password: admin.password,
    });

    const context = await browser.newContext({ storageState: LOGGED_OUT });
    const other = await context.newPage();
    const login = new LoginPage(other);
    const challenge = new MfaChallengePage(other);
    const navigation = new Navigation(other);
    await login.goto();
    await login.logIn({ email: admin.email, password: admin.password });
    await challenge.waitFor();
    await expect(challenge.trustDevice).toHaveAccessibleName('Trust this device for 7 days');
    await challenge.submitCode(totpFor(secret), { trust: true });
    await expect(new HomePage(other).greeting(admin.firstname)).toBeVisible();
    expect(await trustCookie(context)).toMatchObject({ httpOnly: true });

    // Logged out and in again: the password is enough on this browser now.
    await navigation.openUserMenuItem(`${admin.firstname} ${admin.lastname}`, 'Log out');
    await expect(login.subtitle).toBeVisible();
    await login.logIn({ email: admin.email, password: admin.password });
    await expect(new HomePage(other).greeting(admin.firstname)).toBeVisible();

    const profile = new ProfileTwoFactor(other);
    await profile.goto();
    await expect(profile.trustedDevicesHeading).toBeVisible();
    await profile.removeThisDevice();
    await expect(profile.noTrustedDevices).toBeVisible();
    expect(await trustCookie(context)).toBeUndefined();

    await navigation.openUserMenuItem(`${admin.firstname} ${admin.lastname}`, 'Log out');
    await expect(login.subtitle).toBeVisible();
    await login.logIn({ email: admin.email, password: admin.password });
    await challenge.waitFor();
    await context.close();
  });

  test("an administrator removes another user's trusted devices from their user page", async ({
    page,
    browser,
    server,
    storageStates,
  }) => {
    const { secret } = await enrolTotp(server, {
      token: accessToken(storageStates.editor),
      password: editor.password,
    });
    const editorId = await adminUserId(server, editor.email);

    const context = await browser.newContext({ storageState: LOGGED_OUT });
    const editorPage = await context.newPage();
    const login = new LoginPage(editorPage);
    const challenge = new MfaChallengePage(editorPage);
    await login.goto();
    await login.logIn({ email: editor.email, password: editor.password });
    await challenge.submitCode(totpFor(secret), { trust: true });
    await expect(new HomePage(editorPage).greeting(editor.firstname)).toBeVisible();

    const user = new UserPage(page);
    await user.goto(editorId);
    await expect(user.mfaStatus('1 trusted device')).toBeVisible();
    await user.removeTrustedDevices();
    await expect(user.mfaStatus('No trusted devices')).toBeVisible();

    // The editor's browser, trust cookie and all, is asked for a code again.
    await new Navigation(editorPage).openUserMenuItem(
      `${editor.firstname} ${editor.lastname}`,
      'Log out'
    );
    await expect(login.subtitle).toBeVisible();
    await login.logIn({ email: editor.email, password: editor.password });
    await challenge.waitFor();
    await context.close();
  });
});
