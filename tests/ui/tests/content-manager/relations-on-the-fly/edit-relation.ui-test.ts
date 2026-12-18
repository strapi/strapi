import { BASE_SEED, expect, test } from '../../../fixtures';
import { Notifications } from '../../../components';
import { DraftRelationsDialog, EditViewPage, RelationField, RelationModal } from '../../../pages';

import { WEST_HAM, openEntry, openShop, openWestHam } from './steps';

const AUTHOR_EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::author.author\/(?!create)[^/]/;

test.describe('Relations on the fly - Edit a Relation', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'article-west-ham')).toBe(true);
    await page.goto('/admin');
  });

  test('I want to edit an existing relation in a modal and save and publish the related document', async ({
    page,
  }) => {
    const modal = new RelationModal(page);
    const authors = new RelationField(page, 'authors');

    await openWestHam(page);

    // Open the relation modal
    await authors.relation('Coach Beard').click();
    await expect(modal.title('Edit a relation')).toBeVisible();

    // Confirm the relation is initialized with correct data
    const name = modal.textField('name');
    await expect(name).toHaveValue('Coach Beard');

    // Save the related document as draft
    await name.fill('Mr. Coach Beard');
    await modal.saveButton.click();
    // The save has no other visible end: publishing before it lands publishes the old draft. The
    // modal's overlay covers the notification's Close button, so it isn't dismissed.
    await expect(new Notifications(page).get('Saved document')).toBeVisible();
    await expect(name).toHaveValue('Mr. Coach Beard');
    await expect(modal.status('draft')).toBeVisible();

    // Publish the related document: its articles are drafts, so confirm the warning
    await modal.publishButton.click();
    await new DraftRelationsDialog(page).publishButton.click();
    await expect(name).toHaveValue('Mr. Coach Beard');
    await expect(modal.status('published')).toBeVisible();

    // Close the relation modal to see the updated relation on the root document
    await modal.closeButton.click();
    await expect(authors.relation('Mr. Coach Beard')).toBeVisible();
  });

  test('I want to edit an existing relation in a modal and open it in full page', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    await openWestHam(page);

    // Open the relation modal
    await new RelationField(page, 'authors').relation('Coach Beard').click();
    await expect(modal.title('Edit a relation')).toBeVisible();

    // click on the full page icon
    await modal.goToEntryButton.click();
    await expect(page).toHaveURL(AUTHOR_EDIT_URL);
    await expect(new EditViewPage(page).heading('Coach Beard')).toBeVisible();
  });

  test('I want to open a blocks editor modal on top of a relation modal', async ({ page }) => {
    const modal = new RelationModal(page);

    // Open in a relation modal an entry that has a blocks editor
    await openEntry(page, 'Author', 'Coach Beard');
    await new RelationField(page, 'articles').relation(WEST_HAM).click();
    await expect(modal.title('Edit a relation')).toBeVisible();
    // Open the blocks editor modal on top of the relation modal
    await modal.expandButton.click();
    await expect(modal.text('Howdy')).toBeVisible();
    // If the collapse button is available, it means we're indeed in the blocks editor modal
    await modal.collapseButton.click();
  });

  test('I want to open some nested relations and click the back button to open the initial relation', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    await openWestHam(page);

    // Open the relation modal
    await new RelationField(page, 'authors').relation('Coach Beard').click();
    await expect(modal.backButton).toBeDisabled();

    // Open a nested relation
    await modal.relation(WEST_HAM).click();
    await expect(modal.backButton).toBeEnabled();
    // and another nested relation
    await modal.relation('Coach Beard').click();
    await expect(modal.backButton).toBeEnabled();

    // click on the Back button once
    await modal.backButton.click();
    await expect(modal.heading(WEST_HAM)).toBeVisible();
    await expect(modal.backButton).toBeEnabled();

    // click on the Back button again
    await modal.backButton.click();
    await expect(modal.heading('Coach Beard')).toBeVisible();
    await expect(modal.backButton).toBeDisabled();
  });

  test('I want to click on a nested relation in the relation modal without saving the data in the form', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    await openWestHam(page);

    // Open the relation modal
    await new RelationField(page, 'authors').relation('Coach Beard').click();
    await modal.textField('name').fill('Mr. Coach Beard');

    // Open the nested relation
    await modal.relation(WEST_HAM).click();

    // Check the confirmation modal is shown and click confirm
    await modal.confirmDiscard();

    // Check the nested relation modal is shown
    await expect(modal.heading(WEST_HAM)).toBeVisible();
  });

  test('I want to click to close the relation modal without saving the data in the form', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    await openWestHam(page);

    // Open the relation modal
    await new RelationField(page, 'authors').relation('Coach Beard').click();
    await modal.textField('name').fill('Mr. Coach Beard');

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

    await openWestHam(page);

    // Open the relation modal
    await new RelationField(page, 'authors').relation('Coach Beard').click();
    await modal.textField('name').fill('Mr. Coach Beard');

    // click on the full page icon
    await modal.goToEntryButton.click();

    // Check the confirmation modal is shown and click confirm
    await modal.confirmDiscard();

    await expect(page).toHaveURL(AUTHOR_EDIT_URL);
    await expect(new EditViewPage(page).heading('Coach Beard')).toBeVisible();
  });

  test('I want to click the back button to open the previous relation without saving the data in the form', async ({
    page,
  }) => {
    const modal = new RelationModal(page);

    await openWestHam(page);

    // Open the relation modal
    await new RelationField(page, 'authors').relation('Coach Beard').click();

    // Open a nested relation
    await modal.relation(WEST_HAM).click();
    // and another nested relation
    await modal.relation('Coach Beard').click();

    // Change the name of the author
    await modal.textField('name').fill('Mr. Coach Beard');

    // click on the Back button
    await modal.backButton.click();

    // Check the confirmation modal is shown and click confirm
    await modal.confirmDiscard();

    await expect(modal.heading(WEST_HAM)).toBeVisible();
  });

  test('I want to open a relation inside a dynamic zone component, update its content, and save', async ({
    page,
  }) => {
    const modal = new RelationModal(page);
    const products = new RelationField(page, 'products');

    // Step 1. Go to the Shop single-type
    await openShop(page);
    // Step 2. Choose the product carousel component and open its toggle
    await new EditViewPage(page).toggleComponent('Product carousel');
    // Step 3. Select a product
    await products.connect('Nike Mens 23/24 Away Stadium Jersey');
    // Step 4. Open the relation modal
    await products.relation('Nike Mens 23/24 Away Stadium Jersey').click();
    await expect(modal.title('Edit a relation')).toBeVisible();
    await expect(modal.heading('Nike Mens 23/24 Away Stadium Jersey')).toBeVisible();
  });

  test('I want to add a new relation in the edit view, open the relation and change its name, change is status and close the modal and see the changes reflected in the Edit view', async ({
    page,
  }) => {
    const modal = new RelationModal(page);
    const authors = new RelationField(page, 'authors');

    // Step 1. Go to the Article collection-type and open one article
    await openWestHam(page);

    // Step 2. Add a new relation in the authors field
    await authors.connect('Led Tasso');
    await expect(authors.relation('Led Tasso')).toBeVisible();
    await expect(authors.relationStatus('Led Tasso', 'draft')).toBeVisible();

    // Step 3. Open the relation modal
    await authors.relation('Led Tasso').click();

    // Step 4. Change the name of the author and Publish
    const name = modal.textField('name');
    await name.fill('Mr. Led Tasso');
    await modal.publishButton.click();
    await expect(name).toHaveValue('Mr. Led Tasso');
    await expect(modal.status('published')).toBeVisible();

    // Step 5. Close the modal and check the changes are reflected in the Edit view
    await modal.closeButton.click();
    await expect(authors.relation('Mr. Led Tasso')).toBeVisible();
    await expect(authors.relationStatus('Mr. Led Tasso', 'published')).toBeVisible();
  });
});
