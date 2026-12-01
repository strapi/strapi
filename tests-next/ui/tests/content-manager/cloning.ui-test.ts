import { BASE_SEED, expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';
import { Navigation, Notifications } from '../../components';

const EDIT_URL_AUTHOR =
  /\/admin\/content-manager\/collection-types\/api::author.author\/[^/]+(\?.*)?/;
const LIST_URL_AUTHOR = /\/admin\/content-manager\/collection-types\/api::author.author(\?.*)?/;
const CLONE_URL_ARTICLE =
  /\/admin\/content-manager\/collection-types\/api::article.article\/clone\/[^/]+(\?.*)?/;
const EDIT_URL_ARTICLE =
  /\/admin\/content-manager\/collection-types\/api::article.article\/[^/]+(\?.*)?/;
const LIST_URL_ARTICLE = /\/admin\/content-manager\/collection-types\/api::article.article(\?.*)?/;
const LIST_URL_TEAM = /\/admin\/content-manager\/collection-types\/api::team.team(\?.*)?/;
const EDIT_URL_TEAM = /\/admin\/content-manager\/collection-types\/api::team.team\/[^/]+(\?.*)?/;
const CREATE_URL_TEAM = /\/admin\/content-manager\/collection-types\/api::team.team\/create(\?.*)?/;

test.describe('Cloning', () => {
  // The authors, articles and locales of the base seed, back before each test: each one clones.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'coach-beard')).toBe(true);
    await page.goto('/admin');
  });

  test('As a user I want to auto-clone a document', async ({ page }) => {
    /**
     * A document can be auto-cloned if it does not have unique fields
     * or specific relation types that prevents it from being cloned.
     */
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    /**
     * Get to the list view of our articles,
     */
    await list.open('Author');
    await expect(page).toHaveURL(LIST_URL_AUTHOR);
    await expect(list.row('Coach Beard')).toBeVisible();
    await expect(list.row('Coach Beard')).toHaveCount(1);

    /**
     * Open the row actions menu and click on the duplicate button.
     */
    await expect(list.rowActionsButton('Coach Beard')).toBeEnabled();
    await list.duplicate('Coach Beard');
    await new Notifications(page).dismiss('Cloned document');

    /**
     * Now we should be in our edit view with the new document already saved.
     * The save button should be disabled and the publish button enabled.
     */
    await expect(page).toHaveURL(EDIT_URL_AUTHOR);
    await expect(entry.heading('Coach Beard')).toBeVisible();
    await expect(entry.saveButton).toBeDisabled();
    await expect(entry.publishButton).toBeEnabled();

    /**
     * Now to assert it was correctly cloned we can go back to the list view and check
     * if the new document is there.
     */
    await new Navigation(page).contentManagerLink('Author').click();
    await expect(page).toHaveURL(LIST_URL_AUTHOR);
    await expect(list.heading('Author')).toBeVisible();
    await expect(list.row('Coach Beard')).toHaveCount(2);
  });

  test('As a user I want to auto-clone a document in a different locale than the default one', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    /**
     * Get to the list view of our articles,
     */
    await list.open('Team');
    await expect(page).toHaveURL(LIST_URL_TEAM);

    /**
     * Swap to the Spanish locale
     */
    await list.selectLocale('Spanish (es)');

    /**
     * Create the Barcelona entry
     */
    await list.createEntry();
    await expect(page).toHaveURL(CREATE_URL_TEAM);
    await entry.textField('name').fill('FC Barcelona');
    await entry.textField('founded').fill('1899');

    /**
     * Publish the document
     */
    await entry.publishAndWait();

    /**
     * Now we'll go back to the list view to ensure the content has been updated
     */
    await new Navigation(page).contentManagerLink('Team').click();
    await expect(list.row('FC Barcelona')).toHaveCount(1);

    /**
     * Open the row actions menu and click on the duplicate button.
     */
    await expect(list.rowActionsButton('FC Barcelona')).toBeEnabled();
    await list.duplicate('FC Barcelona');
    await new Notifications(page).dismiss('Cloned document');

    /**
     * Now we should be in our edit view with the new document already saved.
     * The save button should be disabled and the publish button enabled.
     */
    await expect(page).toHaveURL(EDIT_URL_TEAM);
    await expect(entry.heading('FC Barcelona')).toBeVisible();
    await expect(entry.saveButton).toBeDisabled();
    await expect(entry.publishButton).toBeEnabled();
  });

  test('As a user I want to clone an entry with relations from the list-view', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const title = 'West Ham post match analysis';

    /**
     * Get to the list view of our articles,
     */
    await list.open('Article');
    await expect(list.row(title)).toBeVisible();
    await expect(list.row(title)).toHaveCount(1);

    /**
     * Open the row actions menu and click on the duplicate button.
     */
    await expect(list.rowActionsButton(title)).toBeEnabled();
    await list.duplicate(title);

    /**
     * This wil fail because the author document type has a UID for its slug.
     */
    const dialog = list.duplicateDialog;
    await expect(dialog.getByText(/This entry can't be duplicated directly./)).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Duplicate' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'Create', exact: true })).toBeVisible();
    await expect(dialog.getByText('slug')).toBeVisible();
    await dialog.getByRole('link', { name: 'Create', exact: true }).click();

    /**
     * Now we should be in our edit view with the new document already saved.
     * The save button should be disabled and the publish button enabled.
     */
    await expect(page).toHaveURL(CLONE_URL_ARTICLE);
    await expect(entry.saveButton).toBeEnabled();
    await expect(entry.publishButton).toBeDisabled(); // we current don't support publish & create in clone routes.
    await entry.textField('slug').fill('');
    await entry.textField('slug').fill('hammers-post-match-analysis');
    await entry.save();
    await new Notifications(page).dismiss('Cloned document');
    await expect(page).toHaveURL(EDIT_URL_ARTICLE);

    /**
     * Now to assert it was correctly cloned we can go back to the list view and check
     * if the new document is there.
     */
    await new Navigation(page).contentManagerLink('Article').click();
    await expect(page).toHaveURL(LIST_URL_ARTICLE);
    await expect(list.heading('Article')).toBeVisible();
    await expect(list.row(title)).toHaveCount(2);
  });
});
