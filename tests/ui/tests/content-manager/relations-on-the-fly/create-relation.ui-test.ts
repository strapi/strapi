import { BASE_SEED, expect, test } from '../../../fixtures';
import { EditViewPage, RelationField, RelationModal } from '../../../pages';

import { WEST_HAM, openWestHam } from './steps';

const CREATE_URL = /\/admin\/content-manager\/collection-types\/api::author.author\/create(\?.*)?/;

test.describe('Relations on the fly - Create a Relation', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'article-west-ham')).toBe(true);
    await page.goto('/admin');
    await openWestHam(page);
  });

  test('I want to create a new relation in a modal and open it in full page', async ({ page }) => {
    const entry = new EditViewPage(page);
    const modal = new RelationModal(page);

    await expect(entry.heading(WEST_HAM)).toBeVisible();

    // Open the relation modal
    await new RelationField(page, 'authors').createRelation();
    await expect(modal.title('Create a relation')).toBeVisible();

    // click on the full page icon
    await modal.goToEntryButton.click();
    await expect(page).toHaveURL(CREATE_URL);
    await expect(entry.heading('Create an entry')).toBeVisible();
  });

  test('I want the parent pre-filled when creating a relation on the fly', async ({ page }) => {
    const modal = new RelationModal(page);

    await new RelationField(page, 'authors').createRelation();

    await expect(modal.title('Create a relation')).toBeVisible();
    await expect(modal.relation(WEST_HAM)).toBeVisible();
  });

  test('I want to click on a new relation in the create relation modal without saving the data in the form', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    // Open the relation modal
    await new RelationField(page, 'authors').createRelation();
    await modal.textField('name').fill('Mr. Coach Hair');

    // Open a new relation in the articles field
    await modal.relationField('articles').createRelation();

    // Check the confirmation modal is shown and click confirm
    await modal.confirmDiscard();

    // Check the nested relation modal is shown
    await expect(modal.title('Create a relation')).toBeVisible();
    await expect(modal.heading('Untitled')).toBeVisible();
    // and the back button is disabled
    await expect(modal.backButton).toBeDisabled();
  });

  test('I want to add a new relation and edit it in the create relation modal without saving the data in the form', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    // Open the relation modal
    await new RelationField(page, 'authors').createRelation();
    await modal.textField('name').fill('Mr. Coach Hair');

    // Parent article is already on the inverse; open it instead of re-adding from the combobox
    await expect(modal.relation(WEST_HAM)).toBeVisible();
    await modal.relation(WEST_HAM).click();

    // Check the confirmation modal is shown and click confirm
    await modal.confirmDiscard();

    // Check the nested relation modal is shown
    await expect(modal.title('Edit a relation')).toBeVisible();
    await expect(modal.heading(WEST_HAM)).toBeVisible();
    // and the back button is disabled
    await expect(modal.backButton).toBeDisabled();
  });

  test('I want to click to close the relation modal without saving the data in the form', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    // Open the relation modal
    await new RelationField(page, 'authors').createRelation();
    await modal.textField('name').fill('Mr. Coach Hair');

    // Click the Close button
    await modal.closeButton.click();

    // Check the confirmation modal is shown and click confirm
    await modal.confirmDiscard();

    await expect(new EditViewPage(page).heading(WEST_HAM)).toBeVisible();
  });

  test('I want to click the button to open the full page without saving the data in the form', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    // Open the relation modal
    await new RelationField(page, 'authors').createRelation();
    await modal.textField('name').fill('Mr. Coach Hair');

    // click on the full page icon
    await modal.goToEntryButton.click();

    // Check the confirmation modal is shown and click confirm
    await modal.confirmDiscard();

    await expect(page).toHaveURL(CREATE_URL);
    await expect(new EditViewPage(page).heading('Create an entry')).toBeVisible();
  });

  test('I want to click the back button to open the previous relation without saving the data in the form', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    // Open the relation modal
    await new RelationField(page, 'authors').relation('Coach Beard').click();

    // Open a nested relation
    await modal.relation(WEST_HAM).click();
    // Open the relation modal
    await modal.relationField('authors').createRelation();

    // Change the name of the author
    await modal.textField('name').fill('Mr. Coach Hair');

    // click on the Back button
    await modal.backButton.click();

    // Check the confirmation modal is shown and click confirm
    await modal.confirmDiscard();

    await expect(modal.heading(WEST_HAM)).toBeVisible();
  });
});
