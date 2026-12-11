import type { Browser, Page } from '@playwright/test';
import { totpFor } from '@strapi/tests-shared';

import {
  CREDENTIALS,
  LOGGED_OUT,
  accessToken,
  adminUserId,
  enrolTotp,
  expect,
  expireMfaGrace,
  test,
} from '../../fixtures';
import { Navigation } from '../../components';
import { HomePage, LoginPage, SecurityPage, UserPage } from '../../pages';

const admin = CREDENTIALS.admin;
const editor = CREDENTIALS.editor;

const LOCKED_MESSAGE =
  'This account is locked because two-factor authentication was not set up in time. Ask an administrator to unlock it.';

// Two-factor authentication exists only in an admin built with its future flag.
test.use({ appVariant: 'admin-mfa', requires: { future: ['unstableAdminMfa'] } });

/** The editor, in a browser of their own: logs in with the password from the login form. */
const editorBrowser = async (browser: Browser) => {
  const context = await browser.newContext({ storageState: LOGGED_OUT });
  const page = await context.newPage();
  const login = new LoginPage(page);
  return {
    page,
    context,
    login,
    home: new HomePage(page),
    async logIn() {
      await login.goto();
      await login.logIn({ email: editor.email, password: editor.password });
    },
    async logOut() {
      await new Navigation(page).openUserMenuItem(
        `${editor.firstname} ${editor.lastname}`,
        'Log out'
      );
      await expect(login.subtitle).toBeVisible();
    },
  };
};

/** Requires two-factor for the Editor role, from the Security page (the caller is enrolled). */
const requireForEditors = async (page: Page) => {
  const security = new SecurityPage(page);
  await security.goto();
  await security.chooseRequirement('Required for selected roles');
  await security.chooseRequiredRoles(['Editor']);
  await security.saveRaisingRequirement();
};

test.describe('Two-factor enforcement', () => {
  // Each test changes the security settings and the users' factors: back to the snapshot first.
  test.use({ resetScope: 'test' });

  test('asks the administrator to set up two-factor before requiring it for others', async ({
    page,
  }) => {
    const security = new SecurityPage(page);
    await security.goto();
    await expect(security.requirement).toHaveText(/Not required/);

    await security.chooseRequirement('Required for everyone');
    await expect(security.enrolFirstHint).toBeVisible();
    await expect(security.saveButton).toBeDisabled();
    await expect(security.profileLink).toHaveAttribute('href', /\/me$/);
  });

  test('a required role gets a grace period, is locked after it, and is unlocked after a step-up', async ({
    page,
    browser,
    server,
    storageStates,
  }) => {
    const { recoveryCodes } = await enrolTotp(server, {
      token: accessToken(storageStates.admin),
      password: admin.password,
    });
    const editorId = await adminUserId(server, editor.email);

    await requireForEditors(page);

    // The editor's first login starts their grace period.
    const editorSide = await editorBrowser(browser);
    await editorSide.logIn();
    await expect(editorSide.home.greeting(editor.firstname)).toBeVisible();
    await expect(editorSide.home.mfaGraceBanner).toBeVisible();

    // Once it is over, the next password login is refused and locks the account.
    await expireMfaGrace(server, editorId);
    await editorSide.logOut();
    await editorSide.logIn();
    await expect(editorSide.login.message(LOCKED_MESSAGE)).toBeVisible();

    // Unlocking lowers the editor's protection: the administrator steps up first.
    const user = new UserPage(page);
    await user.goto(editorId);
    await expect(user.mfaStatus(/^Locked for password login since/)).toBeVisible();
    await user.lowerMfaProtection(
      'Unlock',
      { code: recoveryCodes[0] },
      { title: 'Unlock this account?', notification: 'Account unlocked.' }
    );
    await expect(user.mfaStatus(/^Locked for password login since/)).toBeHidden();
    await expect(user.mfaStatus('Required from next login')).toBeVisible();

    // A new grace period starts at the editor's next login.
    await editorSide.logIn();
    await expect(editorSide.home.greeting(editor.firstname)).toBeVisible();
    await expect(editorSide.home.mfaGraceBanner).toBeVisible();
    await editorSide.context.close();
  });

  test('lowering the requirement is a downgrade that needs a step-up', async ({
    page,
    browser,
    server,
    storageStates,
  }) => {
    const { secret } = await enrolTotp(server, {
      token: accessToken(storageStates.admin),
      password: admin.password,
    });
    await requireForEditors(page);
    const editorSide = await editorBrowser(browser);
    await editorSide.logIn();
    await expect(editorSide.home.mfaGraceBanner).toBeVisible();

    // The enrolment spent the previous step: the current one is free.
    const security = new SecurityPage(page);
    await security.goto();
    await security.chooseRequirement('Not required');
    await security.saveLowering(
      { code: totpFor(secret) },
      { title: 'Lower two-factor requirements?', confirm: 'Lower requirements' }
    );

    await editorSide.logOut();
    await editorSide.logIn();
    await expect(editorSide.home.greeting(editor.firstname)).toBeVisible();
    await expect(editorSide.home.mfaGraceBanner).toBeHidden();
    await editorSide.context.close();
  });

  test("resets another user's two-factor from their user page, after a step-up", async ({
    page,
    browser,
    server,
    storageStates,
  }) => {
    const { recoveryCodes } = await enrolTotp(server, {
      token: accessToken(storageStates.admin),
      password: admin.password,
    });
    await enrolTotp(server, {
      token: accessToken(storageStates.editor),
      password: editor.password,
    });
    const editorId = await adminUserId(server, editor.email);

    const user = new UserPage(page);
    await user.goto(editorId);
    await expect(user.mfaStatus(/^Enabled since/)).toBeVisible();
    await user.lowerMfaProtection(
      'Reset',
      { code: recoveryCodes[0] },
      {
        title: "Reset this user's two-factor authentication?",
        notification: 'Two-factor authentication reset.',
      }
    );
    await expect(user.mfaStatus('Not set up')).toBeVisible();

    // The editor logs in with the password alone again.
    const editorSide = await editorBrowser(browser);
    await editorSide.logIn();
    await expect(editorSide.home.greeting(editor.firstname)).toBeVisible();
    await editorSide.context.close();
  });
});
