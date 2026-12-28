import { CREDENTIALS, expect, test } from '../../fixtures';
import { HomePage } from '../../pages';

// The "Deploy" widget shows only when the admin was built with the strapi-cloud plugin.
test.use({ appVariant: 'strapi-cloud' });

test('a super admin should see the deploy now widget', async ({ page }) => {
  const home = new HomePage(page);
  await home.goto(CREDENTIALS.admin.firstname);

  const deploy = home.widget('Deploy');
  await expect(deploy).toBeVisible();
  await expect(deploy.getByText('Ready to go live')).toBeVisible();
  await expect(deploy.getByText('Deploy with Strapi Cloud')).toBeVisible();
  await expect(home.widgetLink('Deploy', 'Deploy Now')).toBeVisible();
});

test.describe('as an editor', () => {
  test.use({ role: 'editor' });

  test('a user should see the deploy now widget regardless of their role', async ({ page }) => {
    const home = new HomePage(page);
    await home.goto(CREDENTIALS.editor.firstname);

    await expect(home.widget('Deploy')).toBeVisible();
    await expect(home.widgetLink('Deploy', 'Deploy Now')).toBeVisible();
  });
});
