import { ConfirmDialog } from '../../components';
import { expect, test } from '../../fixtures';
import { UsersPage } from '../../pages';

const UNSAVED_MESSAGE =
  'You have unsaved changes. Are you sure you want to close? All your modifications will be lost.';

test.describe('Invite user modal', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
    await new UsersPage(page).open();
  });

  test('closes without asking while the form is untouched', async ({ page }) => {
    const users = new UsersPage(page);
    await users.openInviteDialog();

    await page.keyboard.press('Escape');

    await expect(users.inviteDialog).toBeHidden();
    await expect(new ConfirmDialog(page).root).toBeHidden();
  });

  test('asks before discarding changes on Escape and outside click', async ({ page }) => {
    const users = new UsersPage(page);
    const modal = users.inviteDialog;
    await users.openInviteDialog();
    await users.inviteField('First name').fill('Kai');

    await page.keyboard.press('Escape');

    const confirmDialog = new ConfirmDialog(page);
    const alert = confirmDialog.root;
    await expect(alert).toContainText(UNSAVED_MESSAGE);

    await confirmDialog.cancel();

    await expect(alert).toBeHidden();
    await expect(modal).toBeVisible();
    await expect(users.inviteField('First name')).toHaveValue('Kai');

    // Click the overlay, well outside the modal content. The modal ignores a click in the first
    // ~50 ms after the confirm dialog closes (no DOM change marks the end of that window; the
    // legacy test was flaky for it), far faster than a user can click: click again until the
    // confirm dialog shows.
    await expect(async () => {
      await page.mouse.click(5, 5);
      await expect(alert).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await confirmDialog.confirm();

    await expect(alert).toBeHidden();
    await expect(modal).toBeHidden();
  });

  test('asks before discarding changes from the close and Cancel buttons', async ({ page }) => {
    const users = new UsersPage(page);
    const modal = users.inviteDialog;
    await users.openInviteDialog();
    await users.inviteField('First name').fill('Kai');
    await users.closeInviteDialog();

    const confirmDialog = new ConfirmDialog(page);
    const alert = confirmDialog.root;
    await expect(alert).toContainText(UNSAVED_MESSAGE);
    await confirmDialog.confirm();
    await expect(modal).toBeHidden();

    await users.openInviteDialog();
    await users.inviteField('First name').fill('Kai');
    await users.cancelInvite();

    await expect(alert).toContainText(UNSAVED_MESSAGE);
    await confirmDialog.confirm();
    await expect(modal).toBeHidden();
  });
});
