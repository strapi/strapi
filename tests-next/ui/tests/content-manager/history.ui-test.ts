import { BASE_SEED, CREDENTIALS, expect, test } from '../../fixtures';
import { EditViewPage, HistoryPage, HomePage, ListViewPage, RelationField } from '../../pages';
import { Navigation, Notifications } from '../../components';

import {
  ARTICLE_UID,
  ContentManagerApi,
  HOMEPAGE_UID,
  openArticle,
  openHomepage,
} from './history-steps';

const ARTICLE_EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::article.article\/(?!create)[^/?]+(\?.*)?$/;
const AUTHOR_EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::author.author\/(?!create)[^/?]+(\?.*)?$/;
const ARTICLE_HISTORY_URL =
  /\/admin\/content-manager\/collection-types\/api::article.article\/[^/]+\/history(\?.*)?$/;
const HOMEPAGE_HISTORY_URL =
  /\/admin\/content-manager\/single-types\/api::homepage.homepage\/history(\?.*)?$/;

// The selected version is in the URL once the page has loaded.
const VERSION_ID = /[?&]id=\d+/;

/*
 * Left in tests/e2e/tests/content-manager/history.spec.ts: the tests that save in the
 * Content-Type Builder (renaming a field, adding a relation to the single type), which restart
 * the server. The Content-Type Builder migration will move them.
 */
test.describe('History', { tag: '@ee' }, () => {
  test.use({
    requires: { ee: ['cms-content-history'] },
    // The legacy spec reset before each test: each test creates its own entries and versions.
    seedPlan: BASE_SEED,
    resetScope: 'test',
  });

  test.beforeEach(async ({ seeded }) => {
    // Using `seeded` seeds the plan, again after each reset.
    expect(seeded.entries).not.toHaveLength(0);
  });

  test('A user should be able to restore a history version', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const history = new HistoryPage(page);

    await new HomePage(page).goto(CREDENTIALS.admin.firstname);
    await list.open('Article');
    await list.createEntry();
    await entry.waitFor('Create an entry');

    const titleInput = entry.textField('title');
    // Create an initial entry to also create an initial version
    await titleInput.fill('Being from Kansas');
    await entry.saveAndWait();
    // Update to create another version
    await titleInput.fill('Being from Florida');
    await expect(entry.saveButton).toBeEnabled();
    await entry.saveAndWait();

    await history.open();

    // Select the original version (the older of the two) and restore it
    await expect(history.versions).toHaveCount(2);
    await history.version(1).click();
    await expect(titleInput).toHaveValue('Being from Kansas');
    await history.restore();

    // Back in the edit view, whose field is editable (the history page's are not)
    await expect(titleInput).toBeEnabled();
    await expect(titleInput).toHaveValue('Being from Kansas');
  });

  /*
   * One scenario per test: the versions it starts from are written through the admin API
   * (`ContentManagerApi`), and only the action under test goes through the panel. A notification
   * nothing after it depends on is waited for, not closed.
   */
  test.describe('Collection Type', () => {
    test('A user should see the version an entry created in the panel has, in its locale only', async ({
      page,
      storageStates,
    }) => {
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      const frenchTitle = "N'importe quoi";
      const englishTitle = 'Being from Kansas is a pity';
      await new ContentManagerApi(page, storageStates.admin).createEntry(ARTICLE_UID, 'fr', {
        title: frenchTitle,
      });

      await page.goto(
        `/admin/content-manager/collection-types/${ARTICLE_UID}/create?plugins[i18n][locale]=en`
      );
      await entry.waitFor('Create an entry');
      const titleInput = entry.textField('title');
      await titleInput.fill(englishTitle);
      await entry.save();
      await expect(new Notifications(page).get('Saved document')).toBeVisible();
      await expect(page).toHaveURL(ARTICLE_EDIT_URL);

      await history.open();
      await expect(page).toHaveURL(ARTICLE_HISTORY_URL);
      await expect(history.versions).toHaveCount(1);
      // Assert the id was added after page load
      await expect(page).toHaveURL(VERSION_ID);
      // Assert the most recent version is the current version
      await expect(history.versionText(0, '(current)')).toBeVisible();
      await expect(history.versionText(0, 'Draft')).toBeVisible();
      await expect(titleInput).toBeDisabled();
      await expect(titleInput).toHaveValue(englishTitle);
      // Assert only the english versions are available
      await expect(history.text(frenchTitle)).not.toBeVisible();
    });

    test('A user should be able to select the version before an update', async ({
      page,
      storageStates,
    }) => {
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      const api = new ContentManagerApi(page, storageStates.admin);
      const id = await api.createEntry(ARTICLE_UID, 'en', { title: 'Being from Kansas is a pity' });

      await openArticle(page, id, 'en', 'Being from Kansas is a pity');
      const titleInput = entry.textField('title');
      await titleInput.fill('Being from Kansas City');
      await entry.save();
      await expect(new Notifications(page).get('Saved document')).toBeVisible();

      await history.open();
      await expect(history.versions).toHaveCount(2);
      // Assert the most recent version is the current version
      await expect(titleInput).toHaveValue('Being from Kansas City');
      // Assert the previous version in the list is the expected version
      await history.version(1).click();
      await expect(titleInput).toHaveValue('Being from Kansas is a pity');
      await expect(history.versionText(1, '(current)')).not.toBeVisible();
    });

    test('A user should see a published version after publishing', async ({
      page,
      storageStates,
    }) => {
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      const api = new ContentManagerApi(page, storageStates.admin);
      const id = await api.createEntry(ARTICLE_UID, 'en', { title: 'Being from Kansas City' });

      await openArticle(page, id, 'en', 'Being from Kansas City');
      await entry.publishButton.click();
      await expect(new Notifications(page).get('Published document')).toBeVisible();

      await history.open();
      await expect(history.versions).toHaveCount(2);
      // The current version is the published one
      await expect(history.versionText(0, 'Published')).toBeVisible();
      const titleInput = entry.textField('title');
      await expect(titleInput).toHaveValue('Being from Kansas City');
      // The one before is the draft it was published from
      await history.version(1).click();
      await expect(history.versionText(1, 'Draft')).toBeVisible();
      await expect(titleInput).toHaveValue('Being from Kansas City');
    });

    test('A user should see a modified version after editing a published entry', async ({
      page,
      storageStates,
    }) => {
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      const api = new ContentManagerApi(page, storageStates.admin);
      const id = await api.createEntry(ARTICLE_UID, 'en', { title: 'Being from Kansas City' });
      await api.publishEntry(ARTICLE_UID, id, 'en');

      await openArticle(page, id, 'en', 'Being from Kansas City');
      const titleInput = entry.textField('title');
      await titleInput.fill('Being from Kansas City, Missouri');
      await entry.save();
      await expect(new Notifications(page).get('Saved document')).toBeVisible();

      await history.open();
      await expect(history.versions).toHaveCount(3);
      // Assert the current version is the modified version
      await expect(history.versionText(0, 'Modified')).toBeVisible();
      await expect(titleInput).toHaveValue('Being from Kansas City, Missouri');
    });

    test('A user should see the relations and whether some are missing', async ({ page }) => {
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      const navigation = new Navigation(page);

      await new HomePage(page).goto(CREDENTIALS.admin.firstname);
      // Create new author
      await list.open('Author');
      await list.createEntry();
      await entry.waitFor('Create an entry');
      await entry.textField('name').fill('Will Kitman');
      await entry.saveAndWait();
      await expect(page).toHaveURL(AUTHOR_EDIT_URL);

      // Create new article and add authors to it
      await navigation.contentManagerLink('Article').click();
      await expect(list.heading('Article')).toBeVisible();
      await list.createEntry();
      await entry.waitFor('Create an entry');
      await entry.textField('title').fill('Zava retires');
      const authors = new RelationField(page, 'authors');
      await authors.connect('Will Kitman');
      await expect(authors.relation('Will Kitman')).toBeVisible();
      await authors.connect('Coach Beard');
      // Make sure the relation was added before proceeding to save, otherwise we risk saving too quickly without the relation
      await expect(authors.relation('Coach Beard')).toBeVisible();
      // Confirm the save was succesful before proceeding, otherwise we may end up on the related page before the relation is established
      await entry.saveAndWait();

      // Delete one of the authors, leaving only Coach Beard
      await entry.goToRelation('Will Kitman');
      await expect(page).toHaveURL(AUTHOR_EDIT_URL);
      await entry.deleteEntry();

      // Go to the history page
      await navigation.contentManagerLink('Article').click();
      await list.openEntry('Zava retires');
      await expect(page).toHaveURL(ARTICLE_EDIT_URL);
      await history.open();
      await expect(page).toHaveURL(ARTICLE_HISTORY_URL);

      // Assert that the unknown relation alert is displayed
      await expect(history.relationLink('Coach Beard')).toBeVisible();
      await expect(history.text('Will Kitman')).not.toBeVisible();
      await expect(history.missingRelationAlert).toBeVisible();
    });
  });

  test.describe('Single Type', () => {
    test('A user should see the version a single type created in the panel has, in its locale only', async ({
      page,
      storageStates,
    }) => {
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      const frenchTitle = 'Paris Saint-Germain';
      const englishTitle = 'AFC Richmond';
      await new ContentManagerApi(page, storageStates.admin).saveSingleType(HOMEPAGE_UID, 'fr', {
        title: frenchTitle,
      });

      // No english entry yet: the title is the single type's name
      await openHomepage(page, 'en', 'Homepage');
      const titleInput = entry.textField('title');
      await titleInput.fill(englishTitle);
      await entry.save();
      await expect(new Notifications(page).get('Saved document')).toBeVisible();

      await history.open();
      await expect(page).toHaveURL(HOMEPAGE_HISTORY_URL);
      await expect(history.versions).toHaveCount(1);
      // Assert the id was added after page load
      await expect(page).toHaveURL(VERSION_ID);
      // Assert the most recent version is the current version
      await expect(history.versionText(0, '(current)')).toBeVisible();
      await expect(history.versionText(0, 'Draft')).toBeVisible();
      await expect(titleInput).toBeDisabled();
      await expect(titleInput).toHaveValue(englishTitle);
      // Assert only the english versions are available
      await expect(history.text(frenchTitle)).not.toBeVisible();
    });

    test('A user should be able to select the version before an update', async ({
      page,
      storageStates,
    }) => {
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      await new ContentManagerApi(page, storageStates.admin).saveSingleType(HOMEPAGE_UID, 'en', {
        title: 'AFC Richmond',
      });

      await openHomepage(page, 'en', 'AFC Richmond');
      const titleInput = entry.textField('title');
      await titleInput.fill('Welcome to AFC Richmond');
      await entry.save();
      await expect(new Notifications(page).get('Saved document')).toBeVisible();

      await history.open();
      await expect(page).toHaveURL(HOMEPAGE_HISTORY_URL);
      await expect(history.versions).toHaveCount(2);
      // Assert the most recent version is the current version
      await expect(titleInput).toHaveValue('Welcome to AFC Richmond');
      // Assert the previous version in the list is the expected version
      await history.version(1).click();
      await expect(titleInput).toHaveValue('AFC Richmond');
    });

    test('A user should see a published version after publishing', async ({
      page,
      storageStates,
    }) => {
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      await new ContentManagerApi(page, storageStates.admin).saveSingleType(HOMEPAGE_UID, 'en', {
        title: 'Welcome to AFC Richmond',
      });

      await openHomepage(page, 'en', 'Welcome to AFC Richmond');
      await entry.publishButton.click();
      await expect(new Notifications(page).get('Published document')).toBeVisible();

      await history.open();
      await expect(history.versions).toHaveCount(2);
      // The current version is the most recent published
      await expect(history.versionText(0, 'Published')).toBeVisible();
      const titleInput = entry.textField('title');
      await expect(titleInput).toHaveValue('Welcome to AFC Richmond');
      // The second in the list is the draft version
      await history.version(1).click();
      await expect(history.versionText(1, 'Draft')).toBeVisible();
      await expect(titleInput).toHaveValue('Welcome to AFC Richmond');
    });

    test('A user should see a modified version after editing a published entry', async ({
      page,
      storageStates,
    }) => {
      const entry = new EditViewPage(page);
      const history = new HistoryPage(page);
      const api = new ContentManagerApi(page, storageStates.admin);
      await api.saveSingleType(HOMEPAGE_UID, 'en', { title: 'Welcome to AFC Richmond' });
      await api.publishSingleType(HOMEPAGE_UID, 'en');

      await openHomepage(page, 'en', 'Welcome to AFC Richmond');
      const titleInput = entry.textField('title');
      await titleInput.fill('Welcome to AFC Richmond!');
      await entry.save();
      await expect(new Notifications(page).get('Saved document')).toBeVisible();

      await history.open();
      await expect(history.versions).toHaveCount(3);
      // Assert the current version is the most recent published version
      await expect(titleInput).toHaveValue('Welcome to AFC Richmond!');
      await expect(history.versionText(0, 'Modified')).toBeVisible();
    });
  });
});
