import { BASE_SEED, expect, test } from '../../../fixtures';
import { DraftRelationsDialog, EditViewPage, RelationField, RelationModal } from '../../../pages';

import { WEST_HAM, openWestHam, parentUpdatesDuring } from './steps';

test.describe('Relations on the fly - Create a Relation and Save', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'article-west-ham')).toBe(true);
    await page.goto('/admin');
  });

  test(
    'I want to create a new relation, publish the related document and check if the new relation is added to the parent document',
    { tag: ['@critical'] },
    async ({ page }) => {
      const modal = new RelationModal(page);

      // Step 1. Go to the Article collection-type and open one article
      await openWestHam(page);

      // Step 2. Open the relation modal
      await new RelationField(page, 'authors').createRelation();

      // Step 3. Edit the form
      await expect(modal.title('Create a relation')).toBeVisible();
      await expect(modal.relation(WEST_HAM)).toBeVisible();
      const name = modal.textField('name');
      await expect(name).toHaveValue('');
      await name.fill('Mr. Fred Passo');
      await expect(name).toHaveValue('Mr. Fred Passo');

      // Step 4. Publish the related document (parent article is still draft, so confirm)
      await modal.publishButton.click();
      await new DraftRelationsDialog(page).publishButton.click();
      await expect(name).toHaveValue('Mr. Fred Passo');
      await expect(modal.status('published')).toBeVisible();

      // Wait for publish + parent connect to finish (header flips to Edit) before closing.
      await expect(modal.title('Edit a relation')).toBeVisible();

      // Step 5. Close the relation modal to see the updated relation on the root document
      await modal.closeButton.click();
      await expect(new RelationField(page, 'authors').relation('Mr. Fred Passo')).toBeVisible();
    }
  );

  test('I want to retain unsaved parent changes, unpersisted, when publishing a top-level relation', async ({
    page,
  }) => {
    const updatedTitle = 'West Ham post match analysis - published update';
    const authorName = 'Mr. Published Top Level Relation';
    const entry = new EditViewPage(page);
    const modal = new RelationModal(page);
    const authors = new RelationField(page, 'authors');

    await openWestHam(page);

    const title = entry.textField('title');
    await title.fill(updatedTitle);
    await expect(title).toHaveValue(updatedTitle);

    await authors.createRelation();
    await modal.textField('name').fill(authorName);

    // Connecting the newly published relation must never PUT the parent article to the server —
    // that would silently persist the unsaved title edit above along with it.
    const parentUpdates = await parentUpdatesDuring(
      page,
      '/content-manager/collection-types/api::article.article',
      async () => {
        await modal.publishButton.click();
        await new DraftRelationsDialog(page).publishButton.click();
        await expect(modal.title('Edit a relation')).toBeVisible();
      }
    );
    expect(parentUpdates).toEqual([]);

    // The relation and the title edit both show locally, still unsaved.
    await modal.closeButton.click();
    await expect(authors.relation(authorName)).toBeVisible();
    await expect(title).toHaveValue(updatedTitle);

    // The unsaved title edit was never persisted on the parent's behalf: the user must still
    // explicitly save the parent article for it to stick. The author itself stays connected,
    // because its own publish request already carries the inverse `articles` connect.
    await page.reload();
    await expect(authors.relation(authorName)).toBeVisible();
    await expect(entry.textField('title')).not.toHaveValue(updatedTitle);
  });
});
