import { CREDENTIALS, UPLOADS, expect, test } from '../../fixtures';
import { Navigation } from '../../components';
import {
  AssetsPage,
  ContentTypeBuilderPage,
  EditViewPage,
  HomePage,
  InternationalizationPage,
  ListViewPage,
  ProfilePage,
  TokenPage,
  TokensPage,
  UsersPage,
  WebhooksPage,
} from '../../pages';

const admin = CREDENTIALS.admin;
const ADMIN_FULL_NAME = `${admin.firstname} ${admin.lastname}`;

/** The counts of key statistics, by label, as the widget shows them now. */
const statisticCounts = async (home: HomePage, labels: string[]) => {
  const counts: Record<string, number> = {};
  for (const label of labels) {
    counts[label] = await home.statisticCount(label);
  }
  return counts;
};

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

/*
 * The deploy now widget tests stay in tests/e2e/tests/admin/home.spec.ts: the widget only shows
 * with the strapi-cloud plugin, which the ui app doesn't have.
 */
test.describe('Home as super admin — key statistics', () => {
  // Each test adds one of each item it counts: back to the snapshot before each test. No
  // `BASE_SEED` (the legacy spec imported `with-admin`): the tests compare each count with the one
  // they start from, and seeding its uploads took about 2 s per test on WebKit.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await new HomePage(page).goto(admin.firstname);
  });

  /*
   * The legacy test added the six items in one test, over 12 s on WebKit: it is split in two, the
   * content (an entry, an asset, a locale) and the settings (an admin, a webhook, an API token).
   */
  test('a super admin should see the key statistics widget: entries, assets and locales', async ({
    page,
  }) => {
    const home = new HomePage(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const assets = new AssetsPage(page);
    const locales = new InternationalizationPage(page);

    await expect(home.widget('Project statistics')).toBeVisible();
    const labels = ['Entries', 'Assets', 'Locales'];
    const initial = await statisticCounts(home, labels);

    await list.open('Article');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('title').fill('Test article');
    await entry.saveAndWait();
    await expect(page).toHaveURL(
      /\/admin\/content-manager\/collection-types\/api::article\.article\/(?!create)[^/?]+/
    );

    await assets.open();
    await assets.uploadWithFilePicker(UPLOADS.image);
    await assets.uploadProgress.complete();

    await locales.open();
    await locales.addLocale('A', 'Afrikaans (af)');
    await expect(locales.cell('Afrikaans (af)')).toBeVisible();

    // By URL: the widget keeps its counts in the admin's cache, and only some writes mark them
    // stale (locales, users, webhooks, API tokens, schemas; not an entry or an upload from the
    // Media Library). A page load fetches them for sure.
    await home.goto(admin.firstname);
    for (const label of labels) {
      await expect(home.statistic(label)).toHaveText(`${label}${initial[label] + 1}`);
    }
  });

  test('a super admin should see the key statistics widget: admins, webhooks and API tokens', async ({
    page,
  }) => {
    const home = new HomePage(page);
    const users = new UsersPage(page);
    const webhooks = new WebhooksPage(page);
    const tokens = new TokensPage(page, 'API');
    const token = new TokenPage(page, 'API');

    await expect(home.widget('Project statistics')).toBeVisible();
    const labels = ['Admins', 'Webhooks', 'API Tokens'];
    const initial = await statisticCounts(home, labels);

    await users.open();
    await users.invite({
      firstname: 'New',
      email: 'newadmin@example.com',
      role: 'Author',
    });

    await webhooks.open();
    await webhooks.create({
      name: 'NewWebhook',
      url: 'http://localhost:1337/api/webhooks/new',
    });

    await tokens.open();
    await tokens.create();
    await token.fill({
      name: 'NewAPIToken',
      duration: '30 days',
      type: 'Full access',
    });
    await token.save();
    await expect(page).toHaveURL(/\/admin\/settings\/api-tokens\/(?!create)[^/]+$/);

    // By URL: the widget keeps its counts in the admin's cache, and only some writes mark them
    // stale (locales, users, webhooks, API tokens, schemas; not an entry or an upload from the
    // Media Library). A page load fetches them for sure.
    await home.goto(admin.firstname);
    for (const label of labels) {
      await expect(home.statistic(label)).toHaveText(`${label}${initial[label] + 1}`);
    }
  });

  // The test below saves in the Content-Type Builder: the app is restored before the next test.
  test.describe(() => {
    test.use({ changesSchema: true });

    test('a super admin should see content type and component counts update', async ({ page }) => {
      const home = new HomePage(page);
      const builder = new ContentTypeBuilderPage(page);
      const dialog = builder.typeDialog;

      await expect(home.widget('Project statistics')).toBeVisible();
      const initialContentTypes = await home.statisticCount('Content-Types');
      const initialComponents = await home.statisticCount('Components');

      await builder.openHome();
      await builder.startContentType('collection');
      await expect(dialog.title('Create a collection type')).toBeVisible();
      await dialog.displayName.fill('NewType');
      await expect(dialog.singularId).toHaveValue('new-type');
      await expect(dialog.pluralId).toHaveValue('new-types');
      await dialog.continue();
      await expect(builder.addNewFieldButton).toBeVisible();

      await builder.startComponent();
      await expect(dialog.title('Create a component')).toBeVisible();
      await dialog.displayName.fill('NewComponent');
      await builder.fieldDialog.category.fill('NewCategory');
      await dialog.continue();

      await builder.save();

      await home.goto(admin.firstname);
      await expect(home.statistic('Content-Types')).toHaveText(
        `Content-Types${initialContentTypes + 1}`
      );
      await expect(home.statistic('Components')).toHaveText(`Components${initialComponents + 1}`);
    });
  });
});

test.describe('Home as editor', () => {
  test.use({ role: 'editor' });

  test.beforeEach(async ({ page }) => {
    await new HomePage(page).goto(CREDENTIALS.editor.firstname);
  });

  test('a user should not see the key statistics widget if they are not a super admin', async ({
    page,
  }) => {
    const home = new HomePage(page);

    // The Profile widget is there, so the widgets are loaded.
    await expect(home.widget('Profile')).toBeVisible();
    await expect(home.widget('Project statistics')).not.toBeVisible();
  });
});
