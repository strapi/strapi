import { CREDENTIALS, expect, test } from '../../fixtures';
import { Navigation } from '../../components';
import { HomePage, ProfilePage } from '../../pages';

const admin = CREDENTIALS.admin;
const ADMIN_FULL_NAME = `${admin.firstname} ${admin.lastname}`;

test.describe('Home as super admin', () => {
  // Two tests change the Super Admin's profile: back to the snapshot before each test.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('a user should have a personalized homepage', async ({ page }) => {
    const home = new HomePage(page);
    const profile = new ProfilePage(page);

    /**
     * Assert the user is greeted with their name
     */
    await expect(home.greeting(admin.firstname)).toBeVisible();
    await expect(page).toHaveTitle(/homepage/i);

    // Change the name and make sure it's reflected in the homepage
    await new Navigation(page).openUserMenuItem(ADMIN_FULL_NAME, 'Profile settings');
    await profile.waitFor();
    await profile.firstname.fill('Rebecca');
    await profile.save();
    await home.open();
    await expect(home.greeting('Rebecca')).toBeVisible();
  });

  test('a user should see its profile information', async ({ page }) => {
    const home = new HomePage(page);
    const profile = new ProfilePage(page);
    const profileWidget = home.widget('Profile');

    await expect(profileWidget).toBeVisible();
    await expect(profileWidget.getByText(ADMIN_FULL_NAME)).toBeVisible();
    await expect(profileWidget.getByText(admin.email)).toBeVisible();
    await expect(profileWidget.getByText('Super Admin')).toBeVisible();

    // Change the name and make sure it's reflected in the homepage
    await home.widgetLink('Profile', 'Profile settings').click();
    await profile.waitFor();
    await profile.firstname.fill('Ted');
    await profile.lastname.fill('Lasso');
    await profile.email.fill('ted.lasso@afcrichmond.co.uk');
    await profile.save();
    await home.open();

    await expect(profileWidget.getByText('Ted Lasso')).toBeVisible();
    await expect(profileWidget.getByText('ted.lasso@afcrichmond.co.uk')).toBeVisible();
  });
});

test.describe('Home as editor', () => {
  test.use({ role: 'editor' });

  test.beforeEach(async ({ page }) => {
    await new HomePage(page).goto(CREDENTIALS.editor.firstname);
  });

  // fixme: the Editor sees the widget. Its `roles: ['strapi-super-admin']` (StrapiApp.tsx) is no
  // longer read since the home page filters widgets by `permissions` (#24068). The legacy test
  // passed because it asserted right after the login click, before the home page rendered.
  test.fixme('a user should not see the key statistics widget if they are not a super admin', async ({
    page,
  }) => {
    const home = new HomePage(page);

    // The Profile widget is there, so the widgets are loaded.
    await expect(home.widget('Profile')).toBeVisible();
    await expect(home.widget('Project statistics')).not.toBeVisible();
  });
});
