// Stays in the legacy suite: the deploy now widget only shows with the strapi-cloud plugin, which
// the ui app doesn't have. The other tests moved to tests-next/ui/tests/admin/home.ui-test.ts.
import { test, expect } from '../../../fixtures';
import { login, loginWithApi } from '../../../utils/login';
import { resetDatabaseAndImportDataFromPath } from '../../../utils/dts-import';
import { EDITOR_EMAIL_ADDRESS, EDITOR_PASSWORD } from '../../constants';

test.describe('Home as super admin', () => {
  test.beforeEach(async ({ page }) => {
    await resetDatabaseAndImportDataFromPath('with-admin');
    await loginWithApi({ page });
    await page.goto('/admin');
  });

  test('a super admin should see the deploy now widget', async ({ page }) => {
    const deployWidget = page.locator('[data-strapi-widget-id="plugin::admin.deploy-now"]');
    await expect(deployWidget).toBeVisible();
    await expect(deployWidget.getByText('Ready to go live')).toBeVisible();
    await expect(deployWidget.getByText('Deploy with Strapi Cloud')).toBeVisible();
    await expect(deployWidget.getByRole('link', { name: /deploy now/i })).toBeVisible();
  });
});

test.describe('Home as editor', () => {
  test.beforeEach(async ({ page }) => {
    await resetDatabaseAndImportDataFromPath('with-admin');
    await page.goto('/admin');
    await login({ page, username: EDITOR_EMAIL_ADDRESS, password: EDITOR_PASSWORD });
  });

  test('a user should see the deploy now widget regardless of their role', async ({ page }) => {
    const deployWidget = page.locator('[data-strapi-widget-id="plugin::admin.deploy-now"]');
    await expect(deployWidget).toBeVisible();
    await expect(deployWidget.getByRole('link', { name: /deploy now/i })).toBeVisible();
  });
});
