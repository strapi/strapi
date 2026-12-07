import { BASE_SEED, CREDENTIALS, expect, logIn, test } from '../../../fixtures';
import { EditViewPage, HomePage, ListViewPage } from '../../../pages';

const admin = CREDENTIALS.admin;
const ADMIN_FULL_NAME = `${admin.firstname} ${admin.lastname}`;

test.describe('Home (EE)', () => {
  // The base seed's articles; the test updates one.
  test.use({
    seedPlan: BASE_SEED,
    resetScope: 'test',
    requires: { ee: ['audit-logs'] },
  });

  test.beforeEach(async ({ page, server, seeded }) => {
    expect(seeded.entries.some(({ uid }) => uid === 'api::article.article')).toBe(true);
    // An admin login after the seed, as the legacy spec's `loginWithApi`: the latest log.
    await logIn(server, admin);
    await page.goto('/admin');
  });

  test('a user should see the last activity widget', { tag: '@ee' }, async ({ page }) => {
    const home = new HomePage(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await expect(home.widget('Last activity')).toBeVisible();

    const latestLog = home.latestActivity;
    await expect(latestLog).toBeVisible();
    await expect(home.latestActivityCell(/admin login/i)).toBeVisible();
    await expect(home.latestActivityCell(ADMIN_FULL_NAME)).toBeVisible();

    // Do any action (update an entry)
    await list.open('Article');
    await list.openEntry('West Ham post match analysis');
    await entry.textField('title').fill('West Ham pre match pep talk');
    await entry.save();
    await expect(entry.notification('Saved document')).toBeVisible();

    await home.open();

    await expect(latestLog).toBeVisible();
    await expect(home.latestActivityCell(/update entry \(article\)/i)).toBeVisible();
    await expect(home.latestActivityCell(ADMIN_FULL_NAME)).toBeVisible();
  });
});
